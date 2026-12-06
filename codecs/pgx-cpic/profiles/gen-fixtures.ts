#!/usr/bin/env bun
/**
 * Generates positive and negative FHIR R4 Bundle fixtures for `codecs/pgx-cpic/profiles/fixtures/`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../../src/host.ts";
import { buildPgxCard, SHC2_PGX_PROFILES, type PgxPanel } from "../test-helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

mkdirSync(POS_DIR, { recursive: true });
mkdirSync(NEG_DIR, { recursive: true });

const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "pgx-cpic.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

async function decodePrimaryPanel(panel: PgxPanel): Promise<any> {
  const card = buildPgxCard(panel);
  const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(card));
  if (enc.status !== 0) throw new Error(`shc_encode failed: ${enc.text}`);
  const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
  if (dec.status !== 0) throw new Error(`shc_decode failed: ${dec.text}`);
  return JSON.parse(dec.text).bundle;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------------------
// Positive Fixtures
// ---------------------------------------------------------------------------

// 1. Comprehensive decoded resource:N Bundle (built-in high/mod/low alerts + escape diplotype + custom gene)
const comprehensivePanel: PgxPanel = {
  patient: { family: "Vance", given: ["Elena", "M."], birthDate: "1974-08-19" },
  lab: { name: "Meridian Clinical Genomics Lab" },
  testDate: "2026-04-12",
  results: [
    { gene: "CYP2C19", diplotype: "*2/*2" },
    { gene: "CYP2C9", diplotype: "*1/*3" },
    { gene: "VKORC1", diplotype: "A/A" },
    { gene: "DPYD", diplotype: "*1/*99" }, // escape diplotype -> Indeterminate, 0 implications
    { gene: "HLA-B*57:01", diplotype: "positive" },
    { gene: "G6PD", diplotype: "deficient" },
    {
      gene: {
        coding: [{ system: "http://www.genenames.org", code: "HGNC:4931", display: "HLA-A" }],
        text: "HLA-A*31:01",
      },
      diplotype: "positive",
    },
  ],
};
const pos01 = await decodePrimaryPanel(comprehensivePanel);

// 2. Minimal primary-only urn:uuid: Bundle (empty patient demographics, no Organization, 0 derived Obs)
const minimalPanel: PgxPanel = {
  patient: {},
  testDate: "2026-05-01",
  results: [
    { gene: "CYP2C19", diplotype: "*1/*17" },
    { gene: "VKORC1", diplotype: "G/A" },
  ],
};
const pos02 = buildPgxCard(minimalPanel, { useUuid: true }).bundle;

// 3. All-normal 14-gene decoded Bundle (14 genotypes + 14 derived phenotypes + 0 therapeutic implications)
const allNormalCard = JSON.parse(
  readFileSync(join(CODEC_DIR, "examples", "all-normal-14.model.json"), "utf8"),
);
const pos03 = allNormalCard.bundle;

const positives: [string, unknown][] = [
  ["01-comprehensive-resource-refs.json", pos01],
  ["02-minimal-primary-urn-uuid.json", pos02],
  ["03-all-normal-14-decoded.json", pos03],
];

for (const [name, obj] of positives) {
  writeFileSync(join(POS_DIR, name), `${JSON.stringify(obj, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Negative Fixtures (each violates BOTH closed FSH profile AND pgx-cpic.wasm)
// ---------------------------------------------------------------------------

// 01: Missing Patient entry
const neg01 = clone(pos02);
neg01.entry = neg01.entry.filter((e: any) => e.resource.resourceType !== "Patient");

// 02: Second Patient entry
const neg02 = clone(pos02);
neg02.entry.push({
  fullUrl: "urn:uuid:00000000-0000-4000-8000-999999999999",
  resource: {
    resourceType: "Patient",
    id: "second-pat",
    meta: { profile: [SHC2_PGX_PROFILES.patient] },
  },
});

// 03: Contained resource
const neg03: any = clone(pos02);
neg03.entry[0].resource.contained = [{ resourceType: "Organization", id: "c1", name: "Contained Lab" }];

// 04: Unauthorized extension
const neg04: any = clone(pos02);
neg04.entry[0].resource.extension = [
  { url: "https://example.org/ext/custom", valueString: "disallowed" },
];

// 05: entered-in-error status on Genotype Observation
const neg05: any = clone(pos02);
const neg05Geno: any = neg05.entry.find(
  (e: any) => e.resource.resourceType === "Observation" && e.resource.code?.coding?.[0]?.code === "84413-4",
);
neg05Geno.resource.status = "entered-in-error";

// 06: Dangling subject reference
const neg06: any = clone(pos02);
const neg06Report: any = neg06.entry.find((e: any) => e.resource.resourceType === "DiagnosticReport");
neg06Report.resource.subject = { reference: "resource:999" };

// 07: Unsupported DetectedIssue entry
const neg07 = clone(pos01);
neg07.entry.push({
  fullUrl: "resource:999",
  resource: {
    resourceType: "DetectedIssue",
    id: "unsupported-issue",
    status: "final",
    patient: { reference: "resource:0" },
  },
});

// 08: Derived Phenotype Observation missing codec-derived provenance tag
const neg08 = clone(pos01);
const neg08Pheno = neg08.entry.find(
  (e: any) => e.resource.resourceType === "Observation" && e.resource.code?.coding?.[0]?.code === "53040-2",
);
delete neg08Pheno.resource.meta.tag;

// 09: Unauthorized primitive extension (_birthDate)
const neg09 = clone(pos01);
neg09.entry[0].resource._birthDate = {
  extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
};

// 10: Partial YYYY-MM date violating YYYY-MM-DD invariant
const neg10: any = clone(pos02);
const neg10Report: any = neg10.entry.find((e: any) => e.resource.resourceType === "DiagnosticReport");
neg10Report.resource.effectiveDateTime = "2026-05";

const negatives: [string, unknown][] = [
  ["01-missing-patient.json", neg01],
  ["02-second-patient.json", neg02],
  ["03-contained-resource.json", neg03],
  ["04-unexpected-extension.json", neg04],
  ["05-entered-in-error-status.json", neg05],
  ["06-dangling-reference.json", neg06],
  ["07-unsupported-detected-issue.json", neg07],
  ["08-derived-without-provenance-tag.json", neg08],
  ["09-primitive-extension.json", neg09],
  ["10-invalid-date-format.json", neg10],
];

for (const [name, obj] of negatives) {
  writeFileSync(join(NEG_DIR, name), `${JSON.stringify(obj, null, 2)}\n`);
}

console.log(`Generated ${positives.length} positive and ${negatives.length} negative fixtures for pgx-cpic.`);
