#!/usr/bin/env bun
// Generates the positive and negative closed-profile validation fixture corpus
// under `codecs/genetic-pedigree/profiles/fixtures/`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ageQty,
  buildPedigreeCard,
  EXT_BASE,
} from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const EXAMPLES_DIR = join(CODEC_DIR, "examples");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

const writeJson = (dir: string, file: string, data: unknown) => {
  writeFileSync(join(dir, file), JSON.stringify(data, null, 2) + "\n");
};

// ── Positive fixtures ──

// 1. Comprehensive 18-member HBOC pedigree (`resource:N` fullUrls) from showcase example
const hbocCard = JSON.parse(readFileSync(join(EXAMPLES_DIR, "brca1-hboc-3gen.json"), "utf8"));
const posComprehensive = structuredClone(hbocCard.bundle);
writeJson(POS_DIR, "01-hboc-comprehensive-resource-n.json", posComprehensive);

// 2. Minimal + rich-edge-cases pedigree using `urn:uuid:...` fullUrls & references
// Exercises: urn:uuid, living without bornString (uses ageAge), deceased with deceasedDate,
// unknown vital status, `partial` and `health-unknown` statuses, custom CodeableConcept escapes
// (v3-RoleCode GRNDDAU, MONDO/OMIM condition, custom LOINC variant status), consanguinity.
const posUuidCard = buildPedigreeCard(
  {
    recordedDate: "2026-06-20",
    indication: "Minimal urn:uuid pedigree covering ageAge, deceasedDate, partial/health-unknown, and escapes",
    members: [
      {
        id: "P0",
        name: { family: "Rivera", given: ["Sofia"] },
        sex: "female",
        vitalStatus: "living",
        ageYears: 38,
        relationToProband: "self",
        motherIndex: 1,
        fatherIndex: 2,
        conditions: [
          {
            condition: {
              coding: [
                { system: "http://snomed.info/sct", code: "254837009", display: "Malignant neoplasm of breast" },
              ],
              text: "Early-onset bilateral breast carcinoma",
            },
            onsetAgeYears: 32,
          },
        ],
        variants: [
          {
            gene: "TP53",
            variant: "c.743G>A",
            status: "likely-pathogenic",
          },
        ],
      },
      {
        id: "M1",
        displayLabel: "Mother",
        sex: "female",
        vitalStatus: "living",
        status: "partial",
        ageYears: 66, // No birthYear -> exercises standard ageAge (obeying fhs-1)
        relationToProband: "mother",
        consanguineousPartnerIndex: 2,
      },
      {
        id: "F1",
        displayLabel: "Father",
        sex: "male",
        vitalStatus: "deceased",
        deceasedYear: 2018, // No ageYears -> exercises deceasedDate
        relationToProband: "father",
        consanguineousPartnerIndex: 1,
      },
      {
        id: "U1",
        displayLabel: "Paternal Uncle",
        sex: "male",
        vitalStatus: "unknown",
        status: "health-unknown",
        relationToProband: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode",
              code: "GRNDDAU",
              display: "granddaughter",
            },
          ],
          text: "Extended relative",
        },
      },
    ],
  },
  { fullUrlMode: "uuid" },
);
writeJson(POS_DIR, "02-minimal-urn-uuid.json", posUuidCard.bundle);

// 3. Rules A/B/C positive fixture: omitted recordedDate, Condition.clinicalStatus="remission",
// and custom HGNC code escape (`HGNC:882` / `ATR`) on both proband Variant and FMH variant.
const posRulesAbcCard = buildPedigreeCard({
  indication: "Rules A/B/C conformance: no recordedDate, remission cancer, custom HGNC:882 ATR",
  members: [
    {
      id: "P0",
      name: { family: "M", given: ["Jenny"] },
      sex: "female",
      vitalStatus: "living",
      birthYear: 1974,
      relationToProband: "self",
      motherIndex: 1,
      conditions: [
        {
          condition: "breast-cancer",
          clinicalStatus: "remission",
          onsetAgeYears: 45,
        },
      ],
      variants: [
        {
          gene: "ATR",
          hgnc: "HGNC:882",
          variant: "c.6318A>G",
          status: "vus",
        },
      ],
    },
    {
      id: "M1",
      displayLabel: "Mother",
      sex: "female",
      vitalStatus: "living",
      relationToProband: "mother",
      variants: [
        {
          gene: "ATR",
          hgnc: "HGNC:882",
          variant: "c.6318A>G",
          status: "carrier",
        },
      ],
    },
  ],
});
writeJson(POS_DIR, "03-optional-date-remission-custom-hgnc.json", posRulesAbcCard.bundle);

// ── Negative fixtures (10 targeted mutations — MUST fail both HL7 Validator & WASM shc_encode) ──

const minimalCard = JSON.parse(readFileSync(join(EXAMPLES_DIR, "minimal-nuclear-trio.json"), "utf8"));
const baseMinimal = () => structuredClone(minimalCard.bundle);

// 01: FHIR R4 fhs-1 violation (both bornString and ageAge simultaneously on FamilyMemberHistory)
{
  const b = baseMinimal();
  const fmh = b.entry.find((e: any) => e.resource.resourceType === "FamilyMemberHistory")!.resource;
  fmh.extension = fmh.extension.filter((x: any) => x.url !== `${EXT_BASE}pedigree-age-years`);
  fmh.ageAge = ageQty(63);
  writeJson(NEG_DIR, "01-fhs1-born-and-age.json", b);
}

// 02: Forbidden `entered-in-error` status on FamilyMemberHistory
{
  const b = baseMinimal();
  const fmh = b.entry.find((e: any) => e.resource.resourceType === "FamilyMemberHistory")!.resource;
  fmh.status = "entered-in-error";
  writeJson(NEG_DIR, "02-entered-in-error-status.json", b);
}

// 03: Illegal `Group.member.entity -> FamilyMemberHistory` reference
{
  const b = baseMinimal();
  const grp = b.entry.find((e: any) => e.resource.resourceType === "Group")!.resource;
  const fmhEntry = b.entry.find((e: any) => e.resource.resourceType === "FamilyMemberHistory")!;
  grp.member.push({ entity: { reference: fmhEntry.fullUrl } });
  writeJson(NEG_DIR, "03-group-member-fmh.json", b);
}

// 04: Second Patient entry in Bundle
{
  const b = baseMinimal();
  const pat2 = structuredClone(b.entry[0]!.resource);
  pat2.id = "patient-2";
  b.entry.push({ fullUrl: "resource:99", resource: pat2 });
  writeJson(NEG_DIR, "04-two-patients.json", b);
}

// 05: Contained resource on Patient
{
  const b = baseMinimal();
  b.entry[0]!.resource.contained = [{ resourceType: "Organization", id: "c1", name: "Hidden Clinic" }];
  writeJson(NEG_DIR, "05-contained-resource.json", b);
}

// 06: Primitive extension (`_gender`) on Patient
{
  const b = baseMinimal();
  b.entry[0]!.resource._gender = {
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason",
        valueCode: "unknown",
      },
    ],
  };
  writeJson(NEG_DIR, "06-primitive-extension.json", b);
}

// 07: Dangling internal Reference (`resource:999`)
{
  const b = baseMinimal();
  const fmh = b.entry.find((e: any) => e.resource.resourceType === "FamilyMemberHistory")!.resource;
  fmh.patient = { reference: "resource:999" };
  writeJson(NEG_DIR, "07-dangling-ref.json", b);
}

// 08: Unsupported entry resourceType (`MedicationRequest`)
{
  const b = baseMinimal();
  b.entry.push({
    fullUrl: "resource:98",
    resource: {
      resourceType: "MedicationRequest",
      id: "med-1",
      status: "active",
      intent: "order",
      medicationCodeableConcept: { text: "Tamoxifen" },
      subject: { reference: "resource:0" },
    },
  });
  writeJson(NEG_DIR, "08-unsupported-entry.json", b);
}

// 09: Unauthorized custom extension on FamilyMemberHistory
{
  const b = baseMinimal();
  const fmh = b.entry.find((e: any) => e.resource.resourceType === "FamilyMemberHistory")!.resource;
  fmh.extension.push({
    url: "https://example.org/StructureDefinition/unknown-ext",
    valueString: "unauthorized",
  });
  writeJson(NEG_DIR, "09-unauthorized-extension.json", b);
}

// 10: `pedigree-age-years` on FamilyMemberHistory without `bornString` (must use `ageAge`)
{
  const b = baseMinimal();
  const fmh = b.entry.find((e: any) => e.resource.resourceType === "FamilyMemberHistory")!.resource;
  delete fmh.bornString;
  // Keeps pedigree-age-years extension without bornString -> violates shc2-ped-fmh-age-ext-exclusive
  writeJson(NEG_DIR, "10-pedigree-age-ext-without-born.json", b);
}

console.log("Generated 3 positive and 10 negative fixtures cleanly.");
