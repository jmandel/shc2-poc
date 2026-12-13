#!/usr/bin/env bun
/**
 * Generates positive and negative conformance fixtures for `codecs/dental-chart/profiles/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chartToBundle,
  SNOMED_SYSTEM,
  type DentalChartSpec,
} from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

const writeJson = (dir: string, name: string, obj: unknown) =>
  writeFileSync(join(dir, name), `${JSON.stringify(obj, null, 2)}\n`);

// 1. Positive comprehensive (`resource:N`) with Patient, Practitioner, codec-derived perio-summary,
//    6-site probing/margin/BOP/mobility/furcation, active caries (including I/F/R + custom SNOMED),
//    built-in + custom restorations, and custom SNOMED impacted tooth status.
const comprehensiveSpec: DentalChartSpec = {
  patient: { family: "Patel", given: ["Arjun"], birthDate: "1979-11-04" },
  provider: { name: "Dr. Sarah Kim, DDS" },
  examDate: "2026-04-18",
  note: "Recall periodontal and restorative check",
  teeth: [
    {
      tooth: 1,
      status: {
        coding: [{ system: SNOMED_SYSTEM, code: "235104008", display: "Impacted tooth" }],
        text: "Mesio-angular impacted third molar",
      },
    },
    {
      tooth: 3,
      status: "present",
      probingMm: [3, 2, 4, 3, 2, 5],
      marginMm: [0, -1, 0, 0, 0, -1],
      bop: [false, false, true, false, false, true],
      mobility: 1,
      furcation: 1,
      caries: ["M", "O"],
      restorations: [{ kind: "composite", surfaces: ["O", "D"] }],
    },
    {
      tooth: 8,
      status: "present",
      caries: [
        "R",
        {
          coding: [
            {
              system: SNOMED_SYSTEM,
              code: "716360003",
              display: "Structure of surface of cervical margin of tooth",
            },
          ],
          text: "Subgingival cervical margin",
        },
      ],
      restorations: [
        { kind: "composite", surfaces: ["F", "I"] },
        { kind: { text: "Temporary glass ionomer restoration" } },
      ],
    },
    {
      tooth: 14,
      status: "implant",
      probingMm: [3, 2, 3, 3, 2, 3],
      bop: [false, false, false, false, false, false],
      restorations: [{ kind: "crown" }],
    },
    {
      tooth: 19,
      status: "missing",
      restorations: [{ kind: "pontic" }],
    },
    {
      tooth: 32,
      status: "unerupted",
    },
  ],
};

const posComprehensive = chartToBundle(comprehensiveSpec, {
  includePerioSummary: true,
  useUrnUuid: false,
});
writeJson(POS_DIR, "pos-comprehensive-resource-n.json", posComprehensive);

// 2. Positive minimal (`urn:uuid:...`) WITHOUT perio-summary (verifying optional codec-derived summary)
const minimalSpec: DentalChartSpec = {
  patient: { family: "Nolan", given: ["Claire"], birthDate: "1991-06-14" },
  examDate: "2026-04-12",
  teeth: [
    { tooth: 1, status: "missing" },
    {
      tooth: 3,
      status: "present",
      probingMm: [3, 2, 3, 3, 2, 3],
      bop: [false, false, false, false, false, true],
      restorations: [{ kind: "composite", surfaces: ["O"] }],
    },
  ],
};

const posMinimalNoSummary = chartToBundle(minimalSpec, {
  includePerioSummary: false,
  useUrnUuid: true,
});
writeJson(POS_DIR, "pos-minimal-no-summary-urn-uuid.json", posMinimalNoSummary);

// 3. Positive anonymous Patient (`active: true`) + perio-summary with 0 charted teeth (`urn:uuid:...`)
const emptyTeethSpec: DentalChartSpec = {
  patient: {},
  examDate: "2026-04-18",
  teeth: [],
};
const posEmptyTeeth = chartToBundle(emptyTeethSpec, {
  includePerioSummary: true,
  useUrnUuid: true,
});
writeJson(POS_DIR, "pos-anonymous-empty-teeth-urn-uuid.json", posEmptyTeeth);

// Helper to clone positive fixture for targeted negative mutations
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// --- 10 Negative Fixtures ---

// 1. Fake non-existent THO URI `ada-universal-tooth-designation` in bodySite
{
  const b = clone(posMinimalNoSummary) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation").resource;
  obs.bodySite.coding = [
    {
      system: "http://terminology.hl7.org/CodeSystem/ada-universal-tooth-designation",
      code: "1",
      display: "Universal #1",
    },
  ];
  writeJson(NEG_DIR, "neg-fake-ada-universal-uri.json", b);
}

// 2. Invalid SNOMED CT code `736535008` on periodontal exam Observation
{
  const b = clone(posComprehensive) as any;
  const perio = b.entry.find((e: any) => e.resource.code?.coding?.some((c: any) => c.system === SNOMED_SYSTEM && c.code === "286546002")).resource;
  perio.code.coding[0].code = "736535008";
  perio.code.coding[0].display = "Periodontal pocket depth";
  writeJson(NEG_DIR, "neg-fake-snomed-perio-code.json", b);
}

// 3. `entered-in-error` Observation status
{
  const b = clone(posMinimalNoSummary) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation").resource;
  obs.status = "entered-in-error";
  writeJson(NEG_DIR, "neg-entered-in-error.json", b);
}

// 4. Two Patient entries in Bundle
{
  const b = clone(posMinimalNoSummary) as any;
  b.entry.push({
    fullUrl: "urn:uuid:99999999-9999-4999-8999-999999999999",
    resource: {
      resourceType: "Patient",
      meta: { profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient"] },
      active: true,
    },
  });
  writeJson(NEG_DIR, "neg-two-patients.json", b);
}

// 5. Contained resource inside Observation
{
  const b = clone(posMinimalNoSummary) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation").resource;
  obs.contained = [{ resourceType: "Practitioner", id: "p1", name: [{ text: "Dr. Hidden" }] }];
  writeJson(NEG_DIR, "neg-contained-resource.json", b);
}

// 6. Primitive extension `_birthDate` on Patient
{
  const b = clone(posMinimalNoSummary) as any;
  const pat = b.entry[0].resource;
  pat._birthDate = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "unknown",
      },
    ],
  };
  writeJson(NEG_DIR, "neg-primitive-extension.json", b);
}

// 7. Dangling Observation.subject reference
{
  const b = clone(posMinimalNoSummary) as any;
  const obs = b.entry.find((e: any) => e.resource.resourceType === "Observation").resource;
  obs.subject = { reference: "urn:uuid:deadbeef-dead-4eef-8eef-deadbeef0000" };
  writeJson(NEG_DIR, "neg-dangling-reference.json", b);
}

// 8. Unsupported Condition entry in closed Bundle
{
  const b = clone(posMinimalNoSummary) as any;
  b.entry.push({
    fullUrl: "urn:uuid:88888888-8888-4888-8888-888888888888",
    resource: {
      resourceType: "Condition",
      clinicalStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
      },
      code: { coding: [{ system: SNOMED_SYSTEM, code: "80967001", display: "Dental caries" }] },
      subject: { reference: b.entry[0].fullUrl },
    },
  });
  writeJson(NEG_DIR, "neg-unsupported-entry.json", b);
}

// 9. Disallowed Patient.telecom field
{
  const b = clone(posMinimalNoSummary) as any;
  b.entry[0].resource.telecom = [{ system: "phone", value: "555-0100" }];
  writeJson(NEG_DIR, "neg-patient-telecom.json", b);
}

// 10. Incomplete 3-of-6 probing sites on periodontal Observation
{
  const b = clone(posComprehensive) as any;
  const perio = b.entry.find((e: any) => e.resource.code?.coding?.some((c: any) => c.system === SNOMED_SYSTEM && c.code === "286546002")).resource;
  perio.component = perio.component.filter(
    (c: any) => !["probing-ML", "probing-L", "probing-DL"].includes(c.code.coding[0].code),
  );
  writeJson(NEG_DIR, "neg-partial-probing-sites.json", b);
}

console.log("Generated 3 positive and 10 negative dental-chart fixtures.");
