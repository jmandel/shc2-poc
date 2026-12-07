#!/usr/bin/env bun
/**
 * Generates the positive and negative FHIR R4 Bundle test fixtures for `bp-smbp` closed profiles.
 * Run with: `bun codecs/bp-smbp/profiles/gen-fixtures.ts`
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../../src/host.ts";
import type { Shc2BpSmbpBundle, Shc2BpSmbpCardContents } from "../model.d.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

const P_BUNDLE = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle";
const P_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient";
const P_DEVICE = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-device";
const P_GOAL = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-goal";
const P_AVERAGE = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average";
const P_READING = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading";
const P_HR = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-heart-rate";

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "bp-smbp.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

const VITAL_SIGNS = [
  {
    coding: [
      {
        system: "http://terminology.hl7.org/CodeSystem/observation-category",
        code: "vital-signs",
        display: "Vital Signs",
      },
    ],
  },
];

const BP_CODE = {
  coding: [
    {
      system: "http://loinc.org",
      code: "85354-9",
      display: "Blood pressure panel with all children optional",
    },
  ],
};

// 1. Positive comprehensive fixture (resource:N, canonicalized via bp-smbp.wasm)
const comprehensiveInput: Shc2BpSmbpCardContents = {
  bundle: {
    resourceType: "Bundle",
    meta: { profile: [P_BUNDLE] },
    identifier: {
      system: "urn:ietf:rfc:3986",
      value: "urn:uuid:7c9e6679-7425-40de-944b-e07fc1f90ae7",
    },
    type: "collection",
    timestamp: "2026-04-03T08:00:00-05:00",
    entry: [
      {
        fullUrl: "resource:0",
        resource: {
          resourceType: "Patient",
          id: "0",
          meta: { profile: [P_PATIENT] },
          identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "MRN-559102" }],
          name: [{ family: "Osei", given: ["Kwame", "A"] }],
          gender: "male",
          birthDate: "1959-04-27",
        },
      },
      {
        fullUrl: "resource:1",
        resource: {
          resourceType: "Device",
          id: "1",
          meta: { profile: [P_DEVICE] },
          udiCarrier: [{ carrierHRF: "(01)00073796265453(21)202509014829LF" }],
          manufacturer: "OMRON Healthcare",
          serialNumber: "202509014829LF",
          deviceName: [{ name: "Omron Platinum BP5450", type: "user-friendly-name" }],
          modelNumber: "BP5450",
          type: {
            coding: [
              {
                system: "urn:iso:std:iso:11073:10101",
                code: "528391",
                display: "MDC_DEV_SPEC_PROFILE_BP",
              },
            ],
            text: "Blood pressure monitor",
          },
        },
      },
      {
        fullUrl: "resource:2",
        resource: {
          resourceType: "Goal",
          id: "bp-target",
          meta: { profile: [P_GOAL] },
          lifecycleStatus: "active",
          description: { text: "Target home blood pressure" },
          subject: { reference: "resource:0" },
          target: [
            {
              measure: {
                coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }],
              },
              detailQuantity: {
                value: 130,
                comparator: "<",
                unit: "mmHg",
                system: "http://unitsofmeasure.org",
                code: "mm[Hg]",
              },
            },
            {
              measure: {
                coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }],
              },
              detailQuantity: {
                value: 80,
                comparator: "<",
                unit: "mmHg",
                system: "http://unitsofmeasure.org",
                code: "mm[Hg]",
              },
            },
          ],
        },
      },
      {
        fullUrl: "resource:3",
        resource: {
          resourceType: "Observation",
          id: "bp-0",
          meta: { profile: [P_READING] },
          status: "final",
          category: VITAL_SIGNS,
          code: BP_CODE,
          subject: { reference: "resource:0" },
          effectiveDateTime: "2026-04-01T07:15:00-05:00",
          issued: "2026-04-01T07:15:00-05:00",
          performer: [{ reference: "resource:0" }],
          note: [{ text: "Rested 5 minutes before morning measurement" }],
          bodySite: {
            coding: [{ system: "http://snomed.info/sct", code: "368208006", display: "Left upper arm structure" }],
          },
          device: { reference: "resource:1" },
          component: [
            {
              code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
              valueQuantity: { value: 134, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
              valueQuantity: { value: 84, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
              valueQuantity: { value: 68, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8361-8", display: "Bdy position with respect to gravity" }],
              },
              valueCodeableConcept: {
                coding: [{ system: "http://snomed.info/sct", code: "33586001", display: "Sitting position" }],
              },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8358-4", display: "Blood pressure device Cuff size" }],
              },
              valueCodeableConcept: {
                coding: [
                  {
                    system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
                    code: "cuff-large",
                    display: "Large adult",
                  },
                ],
              },
            },
          ],
        },
      },
      {
        fullUrl: "resource:4",
        resource: {
          resourceType: "Observation",
          id: "bp-1",
          meta: { profile: [P_READING] },
          status: "final",
          category: VITAL_SIGNS,
          code: BP_CODE,
          subject: { reference: "resource:0" },
          effectiveDateTime: "2026-04-01T19:30:00-05:00",
          issued: "2026-04-01T19:30:00-05:00",
          performer: [{ reference: "resource:0" }],
          bodySite: {
            coding: [{ system: "http://snomed.info/sct", code: "368209003", display: "Right upper arm structure" }],
          },
          device: { reference: "resource:1" },
          component: [
            {
              code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
              valueQuantity: { value: 128, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
              valueQuantity: { value: 79, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
              valueQuantity: { value: 72, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8361-8", display: "Bdy position with respect to gravity" }],
              },
              valueCodeableConcept: {
                coding: [{ system: "http://snomed.info/sct", code: "10904000", display: "Orthostatic body position" }],
              },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8358-4", display: "Blood pressure device Cuff size" }],
              },
              valueCodeableConcept: {
                coding: [
                  {
                    system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
                    code: "cuff-large",
                    display: "Large adult",
                  },
                ],
              },
            },
          ],
        },
      },
      {
        fullUrl: "resource:5",
        resource: {
          resourceType: "Observation",
          id: "bp-2",
          meta: { profile: [P_READING] },
          status: "final",
          category: VITAL_SIGNS,
          code: BP_CODE,
          subject: { reference: "resource:0" },
          effectiveDateTime: "2026-04-02T07:20:00-05:00",
          issued: "2026-04-02T07:20:00-05:00",
          performer: [{ reference: "resource:0" }],
          note: [{ text: "Irregular pulse icon appeared on cuff" }],
          bodySite: {
            coding: [{ system: "http://snomed.info/sct", code: "368208006", display: "Left upper arm structure" }],
          },
          device: { reference: "resource:1" },
          component: [
            {
              code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
              valueQuantity: { value: 142, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
              valueQuantity: { value: 88, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
              valueQuantity: { value: 74, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8361-8", display: "Bdy position with respect to gravity" }],
              },
              valueCodeableConcept: {
                coding: [{ system: "http://snomed.info/sct", code: "33586001", display: "Sitting position" }],
              },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8358-4", display: "Blood pressure device Cuff size" }],
              },
              valueCodeableConcept: { text: "Wide-range cuff (22-42 cm)" },
            },
            {
              code: {
                coding: [
                  {
                    system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
                    code: "irregular-pulse",
                    display: "Irregular pulse detected",
                  },
                ],
              },
              valueBoolean: true,
            },
          ],
        },
      },
    ],
  },
};

const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(comprehensiveInput));
if (enc.status !== 0) throw new Error(`shc_encode failed: ${enc.text}`);
const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
if (dec.status !== 0) throw new Error(`shc_decode failed: ${dec.text}`);
const posComprehensive = (JSON.parse(dec.text) as { bundle: Shc2BpSmbpBundle }).bundle as Record<string, any>;

// 2. Positive minimal fixture (urn:uuid:, raw readings only — no derived summaries/device/goal)
const PAT_UUID = "urn:uuid:11111111-2222-4333-8444-555555555555";
const BP1_UUID = "urn:uuid:22222222-2222-4333-8444-555555555551";
const BP2_UUID = "urn:uuid:22222222-2222-4333-8444-555555555552";

const posMinimalUrnUuid = {
  resourceType: "Bundle",
  meta: { profile: [P_BUNDLE] },
  type: "collection",
  entry: [
    {
      fullUrl: PAT_UUID,
      resource: {
        resourceType: "Patient",
        meta: { profile: [P_PATIENT] },
        name: [{ family: "Patel", given: ["Asha"] }],
        gender: "female",
        birthDate: "1992-08-19",
      },
    },
    {
      fullUrl: BP1_UUID,
      resource: {
        resourceType: "Observation",
        meta: { profile: [P_READING] },
        status: "final",
        category: VITAL_SIGNS,
        code: BP_CODE,
        subject: { reference: PAT_UUID },
        effectiveDateTime: "2026-04-01T07:15:00-05:00",
        issued: "2026-04-01T07:15:00-05:00",
        performer: [{ reference: PAT_UUID }],
        component: [
          {
            code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
            valueQuantity: { value: 116, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
          },
          {
            code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
            valueQuantity: { value: 74, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
          },
        ],
      },
    },
    {
      fullUrl: BP2_UUID,
      resource: {
        resourceType: "Observation",
        meta: { profile: [P_READING] },
        status: "final",
        category: VITAL_SIGNS,
        code: BP_CODE,
        subject: { reference: PAT_UUID },
        effectiveDateTime: "2026-04-01T19:30:00-05:00",
        issued: "2026-04-01T19:30:00-05:00",
        performer: [{ reference: PAT_UUID }],
        component: [
          {
            code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
            valueQuantity: { value: 118, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
          },
          {
            code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
            valueQuantity: { value: 76, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
          },
        ],
      },
    },
  ],
};

// 3. Positive standalone-HR fixture (urn:uuid:, exercises Shc2BpSmbpHeartRate + Device + Goal)
const DEV_UUID = "urn:uuid:33333333-2222-4333-8444-555555555555";
const GOAL_UUID = "urn:uuid:44444444-2222-4333-8444-555555555555";
const HR1_UUID = "urn:uuid:55555555-2222-4333-8444-555555555551";

const posStandaloneHrUrnUuid = {
  resourceType: "Bundle",
  meta: { profile: [P_BUNDLE] },
  type: "collection",
  entry: [
    clone(posMinimalUrnUuid.entry[0]),
    {
      fullUrl: DEV_UUID,
      resource: {
        resourceType: "Device",
        meta: { profile: [P_DEVICE] },
        manufacturer: "OMRON Healthcare",
        deviceName: [{ name: "Omron 3 Series BP7100", type: "user-friendly-name" }],
        modelNumber: "BP7100",
        type: {
          coding: [
            {
              system: "urn:iso:std:iso:11073:10101",
              code: "528391",
              display: "MDC_DEV_SPEC_PROFILE_BP",
            },
          ],
          text: "Blood pressure monitor",
        },
      },
    },
    {
      fullUrl: GOAL_UUID,
      resource: {
        resourceType: "Goal",
        meta: { profile: [P_GOAL] },
        lifecycleStatus: "active",
        description: { text: "Target home blood pressure" },
        subject: { reference: PAT_UUID },
        target: [
          {
            measure: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
            detailQuantity: {
              value: 130,
              comparator: "<",
              unit: "mmHg",
              system: "http://unitsofmeasure.org",
              code: "mm[Hg]",
            },
          },
          {
            measure: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
            detailQuantity: {
              value: 80,
              comparator: "<",
              unit: "mmHg",
              system: "http://unitsofmeasure.org",
              code: "mm[Hg]",
            },
          },
        ],
      },
    },
    {
      ...clone(posMinimalUrnUuid.entry[1]),
      resource: {
        ...clone(posMinimalUrnUuid.entry[1]!.resource),
        device: { reference: DEV_UUID },
      },
    },
    {
      fullUrl: HR1_UUID,
      resource: {
        resourceType: "Observation",
        meta: { profile: [P_HR] },
        status: "final",
        category: VITAL_SIGNS,
        code: {
          coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }],
        },
        subject: { reference: PAT_UUID },
        effectiveDateTime: "2026-04-01T07:15:00-05:00",
        issued: "2026-04-01T07:15:00-05:00",
        performer: [{ reference: PAT_UUID }],
        valueQuantity: { value: 64, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
        device: { reference: DEV_UUID },
      },
    },
  ],
};

// 4. Positive summary-only fixture (0 raw readings, primary CardX AverageSMBP + Device + Goal, canonicalized via bp-smbp.wasm)
const summaryOnlyInput: Shc2BpSmbpCardContents = {
  bundle: {
    resourceType: "Bundle",
    meta: { profile: [P_BUNDLE] },
    type: "collection",
    entry: [
      clone(comprehensiveInput.bundle.entry[0]!),
      clone(comprehensiveInput.bundle.entry[1]!),
      clone(comprehensiveInput.bundle.entry[2]!),
      {
        fullUrl: "resource:3",
        resource: {
          resourceType: "Observation",
          id: "bp-average-overall",
          meta: { profile: [P_AVERAGE] },
          extension: [
            {
              url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt",
              valueInteger: 28,
            },
          ],
          status: "final",
          category: VITAL_SIGNS,
          code: {
            coding: [
              {
                system: "http://loinc.org",
                code: "96607-7",
                display: "Blood pressure panel mean systolic and mean diastolic",
              },
            ],
            text: "Overall Average Blood Pressure",
          },
          subject: { reference: "resource:0" },
          effectivePeriod: {
            start: "2026-03-20T07:15:00-05:00",
            end: "2026-04-02T19:30:00-05:00",
          },
          issued: "2026-04-02T19:30:00-05:00",
          performer: [{ reference: "resource:0" }],
          interpretation: [
            {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                  code: "H",
                  display: "High",
                },
              ],
              text: "Stage 1 Hypertension",
            },
          ],
          device: { reference: "resource:1" },
          component: [
            {
              code: {
                coding: [
                  { system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" },
                  { system: "http://loinc.org", code: "96608-5", display: "Systolic blood pressure mean" },
                ],
              },
              valueQuantity: { value: 134, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: {
                coding: [
                  { system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" },
                  { system: "http://loinc.org", code: "96609-3", display: "Diastolic blood pressure mean" },
                ],
              },
              valueQuantity: { value: 84, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            },
            {
              code: {
                coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }],
              },
              valueQuantity: { value: 71, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
            },
          ],
        },
      },
    ],
  },
};

const sumEnc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(summaryOnlyInput));
if (sumEnc.status !== 0) throw new Error(`shc_encode(summaryOnly) failed: ${sumEnc.text}`);
const sumDec = await callCodecExport(wasmMod, "shc_decode", sumEnc.bytes);
if (sumDec.status !== 0) throw new Error(`shc_decode(summaryOnly) failed: ${sumDec.text}`);
const posSummaryOnly = (JSON.parse(sumDec.text) as { bundle: Shc2BpSmbpBundle }).bundle as Record<string, any>;

// Clean & write positive fixtures
rmSync(POS_DIR, { recursive: true, force: true });
rmSync(NEG_DIR, { recursive: true, force: true });
mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

writeJson(join(POS_DIR, "pos-comprehensive-resource-n.json"), posComprehensive);
writeJson(join(POS_DIR, "pos-minimal-urn-uuid.json"), posMinimalUrnUuid);
writeJson(join(POS_DIR, "pos-standalone-hr-urn-uuid.json"), posStandaloneHrUrnUuid);
writeJson(join(POS_DIR, "pos-summary-only.json"), posSummaryOnly);

// Build 10 targeted negative mutations from posComprehensive
function firstReadingEntry(bundle: any): any {
  const e = bundle.entry.find(
    (x: any) =>
      x.resource?.resourceType === "Observation" &&
      x.resource?.code?.coding?.some((c: any) => c.code === "85354-9"),
  );
  if (!e) throw new Error("missing reading entry");
  return e;
}

// 1. Two patients
{
  const b = clone(posComprehensive);
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Patient",
      id: "99",
      meta: { profile: [P_PATIENT] },
      name: [{ family: "Duplicate", given: ["Patient"] }],
    },
  });
  writeJson(join(NEG_DIR, "neg-two-patients.json"), b);
}

// 2. Entered-in-error BP reading
{
  const b = clone(posComprehensive);
  firstReadingEntry(b).resource.status = "entered-in-error";
  writeJson(join(NEG_DIR, "neg-entered-in-error-reading.json"), b);
}

// 3. Unsupported Patient.telecom
{
  const b = clone(posComprehensive);
  b.entry[0].resource.telecom = [{ system: "phone", value: "555-0199" }];
  writeJson(join(NEG_DIR, "neg-patient-telecom.json"), b);
}

// 4. Contained resource
{
  const b = clone(posComprehensive);
  firstReadingEntry(b).resource.contained = [
    {
      resourceType: "Device",
      id: "cdev",
      deviceName: [{ name: "Contained Cuff", type: "user-friendly-name" }],
    },
  ];
  writeJson(join(NEG_DIR, "neg-contained-resource.json"), b);
}

// 5. Unsupported entry resource (Condition)
{
  const b = clone(posComprehensive);
  b.entry.push({
    fullUrl: "resource:99",
    resource: {
      resourceType: "Condition",
      id: "cond-1",
      subject: { reference: "resource:0" },
      code: { text: "Essential hypertension" },
    },
  });
  writeJson(join(NEG_DIR, "neg-unsupported-condition.json"), b);
}

// 6. Primitive extension on Patient._birthDate
{
  const b = clone(posComprehensive);
  b.entry[0].resource._birthDate = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "masked",
      },
    ],
  };
  writeJson(join(NEG_DIR, "neg-primitive-extension.json"), b);
}

// 7. Dangling reference
{
  const b = clone(posComprehensive);
  firstReadingEntry(b).resource.device = { reference: "resource:999" };
  writeJson(join(NEG_DIR, "neg-dangling-reference.json"), b);
}

// 8. BP comparator on systolic reading
{
  const b = clone(posComprehensive);
  firstReadingEntry(b).resource.component[0].valueQuantity.comparator = ">";
  writeJson(join(NEG_DIR, "neg-bp-comparator.json"), b);
}

// 9. Wrong UCUM unit on systolic reading
{
  const b = clone(posComprehensive);
  firstReadingEntry(b).resource.component[0].valueQuantity.code = "kPa";
  firstReadingEntry(b).resource.component[0].valueQuantity.unit = "kPa";
  writeJson(join(NEG_DIR, "neg-wrong-unit.json"), b);
}

// 10. Cancelled Goal lifecycleStatus
{
  const b = clone(posComprehensive);
  const goal = b.entry.find((e: any) => e.resource?.resourceType === "Goal");
  goal.resource.lifecycleStatus = "cancelled";
  writeJson(join(NEG_DIR, "neg-goal-cancelled.json"), b);
}

console.log("Generated 4 positive and 10 negative bp-smbp profile fixtures.");
