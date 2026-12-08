#!/usr/bin/env bun
/**
 * Deterministic Tier-3 PACIO ADI / POLST Domain Pack (`TPK2` v2) generator.
 *
 * Compiles official PACIO ADI 2.0 / POLST LOINC, SNOMED CT, and HL7 THO codes
 * into `codecs/adi-polst/rust/core/assets/pacio-adi.tpk.br` (~1.5 KiB Br11, <128 concepts
 * so every domain concept receives a 1-byte uvarint ordinal `0..K-1` ahead of Tier-1 THO!).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { encodeTpk2, Tpk2Reader, type Tpk2SystemInput } from "../../../tools/gen-tho-pack.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const outFlagIdx = process.argv.indexOf("--out");
const OUT_BR =
  outFlagIdx >= 0 && process.argv[outFlagIdx + 1]
    ? process.argv[outFlagIdx + 1]!
    : join(HERE, "core", "assets", "pacio-adi.tpk.br");

const CS_LOINC = "http://loinc.org";
const CS_SNOMED = "http://snomed.info/sct";
const CS_ADI_PREF_CAT = "http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS";
const CS_ROLE = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const CS_NULLF = "http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
const CS_CSCOPE = "http://terminology.hl7.org/CodeSystem/consentscope";
const CS_V2_0360 = "http://terminology.hl7.org/CodeSystem/v2-0360";
const CS_DOC_COMP = "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion";
const CS_DATA_OP = "http://terminology.hl7.org/CodeSystem/v3-DataOperation";
const CS_PROV_PART = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const CS_ASTM_SIG = "urn:iso-astm:E1762-95:2013";

const SYSTEMS: Tpk2SystemInput[] = [
  {
    system: CS_LOINC,
    concepts: [
      { code: "100821-8", pt: "National POLST form: portable medical order panel" },
      { code: "42348-3", pt: "Advance Healthcare Directives" },
      { code: "93037-0", pt: "Portable Medical Order Form", fsn: "Portable medical order form" },
      { code: "100822-6", pt: "Cardiopulmonary resuscitation orders" },
      { code: "100823-4", pt: "Initial portable medical treatment orders" },
      { code: "100825-9", pt: "Medically assisted nutrition orders" },
      { code: "LA33473-2", pt: "Full treatments" },
      { code: "LA33474-0", pt: "Selective treatments" },
      { code: "LA33475-7", pt: "Comfort-focused treatments" },
      { code: "LA33470-8", pt: "Attempt cardiopulmonary resuscitation" },
      { code: "LA33471-6", pt: "Do not attempt resuscitation" },
      { code: "81335-2", pt: "Patient Healthcare agent" },
      { code: "81337-8", pt: "Patient Goals, preferences, and priorities upon death" },
      { code: "81334-5", pt: "Patient Personal advance care plan" },
      { code: "75781-5", pt: "Thoughts on organ and tissue donations Narrative - Reported" },
      { code: "75782-3", pt: "Thoughts regarding autopsy Narrative - Reported" },
      { code: "75780-7", pt: "Preferred location to spend final days if possible to choose Narrative - Reported" },
      { code: "81364-2", pt: "Religious or cultural beliefs Narrative - Reported" },
      { code: "87528-6", pt: "Personal health goal" },
      { code: "75783-1", pt: "Primary healthcare agent [Reported]" },
      { code: "75784-9", pt: "First alternate healthcare agent [Reported]" },
      { code: "75785-6", pt: "Second alternate healthcare agent [Reported]" },
      { code: "81340-2", pt: "Goals AndOr preferences in order of priority Narrative - Reported" },
      { code: "81338-6", pt: "Patient Goals, preferences, and priorities for medical treatment" },
    ],
  },
  {
    system: CS_SNOMED,
    concepts: [
      { code: "304252001", pt: "For resuscitation" },
      { code: "304253006", pt: "Not for resuscitation" },
      { code: "133918004", pt: "Comfort measures" },
      { code: "112798008", pt: "Insertion of endotracheal tube" },
      { code: "229912004", pt: "Enteral feeding" },
      { code: "281800008", pt: "Intravenous fluid replacement" },
      { code: "281789004", pt: "Antibiotic therapy" },
      { code: "19712007", pt: "Patient transfer, to another health care facility" },
      { code: "105461009", pt: "Organ donor" },
      { code: "161034004", pt: "Not willing to be a donor" },
    ],
  },
  {
    system: CS_ADI_PREF_CAT,
    concepts: [{ code: "care-experience-preference", pt: "Care experience preference" }],
  },
  {
    system: CS_ROLE,
    concepts: [
      { code: "HPOWATT", pt: "healthcare power of attorney" },
      { code: "SPS", pt: "spouse" },
      { code: "CHILD", pt: "child" },
      { code: "SONC", pt: "son" },
      { code: "DAUINLAW", pt: "daughter in-law" },
      { code: "PRN", pt: "parent" },
      { code: "SIB", pt: "sibling" },
      { code: "DOMPART", pt: "domestic partner" },
      { code: "FRND", pt: "unrelated friend" },
      { code: "POWATT", pt: "power of attorney" },
      { code: "GUARD", pt: "guardian" },
    ],
  },
  {
    system: CS_NULLF,
    concepts: [{ code: "OTH", pt: "other" }],
  },
  {
    system: CS_CSCOPE,
    concepts: [{ code: "adr", pt: "Advanced Care Directive" }],
  },
  {
    system: CS_V2_0360,
    concepts: [
      { code: "MD", pt: "Doctor of Medicine" },
      { code: "NP", pt: "Nurse Practitioner" },
      { code: "PA", pt: "Physician Assistant" },
      { code: "DO", pt: "Doctor of Osteopathy" },
    ],
  },
  {
    system: CS_DOC_COMP,
    concepts: [{ code: "LA", pt: "legally authenticated" }],
  },
  {
    system: CS_DATA_OP,
    concepts: [{ code: "CREATE", pt: "create" }],
  },
  {
    system: CS_PROV_PART,
    concepts: [
      { code: "author", pt: "Author" },
      { code: "verifier", pt: "Verifier" },
      { code: "attester", pt: "Attester" },
    ],
  },
  {
    system: CS_ASTM_SIG,
    concepts: [
      { code: "1.2.840.10065.1.12.1.1", pt: "Author's Signature" },
      { code: "1.2.840.10065.1.12.1.5", pt: "Verification Signature" },
    ],
  },
];

const encoded = encodeTpk2({
  packName: "pacio-adi-domain",
  packVersion: "2.0.0",
  systems: SYSTEMS,
  blockSize: 128,
  hasPriorityOrder: true,
});

// Verify self-consistency via Tpk2Reader
const reader = new Tpk2Reader(encoded.bytes);
if (reader.totalConcepts !== encoded.conceptCount || encoded.conceptCount > 127) {
  throw new Error(`Unexpected concept count: ${encoded.conceptCount} (must fit 1-byte uvarint <= 127)`);
}
for (let ord = 0; ord < reader.totalConcepts; ord++) {
  const c = reader.decodeOrdinal(ord);
  if (!c) throw new Error(`Missing ordinal ${ord}`);
  const found = reader.lookup(c.system, c.code);
  if (found !== ord) {
    throw new Error(`Round-trip lookup mismatch at ordinal ${ord}: got ${found}`);
  }
}

const br = brotliCompressSync(encoded.bytes, {
  params: {
    [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
    [zlibConstants.BROTLI_PARAM_LGWIN]: 22,
  },
});

mkdirSync(dirname(OUT_BR), { recursive: true });
writeFileSync(OUT_BR, br);
console.log(
  `Wrote ${OUT_BR}: ${encoded.systemCount} systems, ${encoded.conceptCount} concepts (${encoded.dualFsnCount} dual FSN), raw=${encoded.bytes.length} B, br11=${br.length} B`,
);
