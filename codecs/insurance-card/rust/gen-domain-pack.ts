#!/usr/bin/env bun
/**
 * Deterministic Tier-3 CARIN C4DIC / SHC2 Insurance-Card Domain Pack (`TPK2` v2) generator.
 *
 * Compiles official CARIN C4DIC, DaVinci Drug Formulary, SHC2 Insurance Card, and high-frequency
 * HL7 THO codes into `codecs/insurance-card/rust/core/assets/c4dic.tpk.br` (~1.9 KiB Br11, <128
 * concepts so every domain concept receives a 1-byte uvarint ordinal `0..K-1` ahead of Tier-1 THO!).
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
    : join(HERE, "core", "assets", "c4dic.tpk.br");

const CS_COPAY_TYPE = "http://terminology.hl7.org/CodeSystem/coverage-copay-type";
const CS_C4DIC_COPAY = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS";
const CS_C4DIC_CONTACT = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS";
const CS_C4DIC_ID = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const CS_USDF_TIER =
  "http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE";
const CS_BENEFIT_TYPE = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-type";
const CS_BENEFIT_CAT = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category";
const CS_COST_KIND = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind";
const CS_PLAN_TYPE = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type";
const CS_CONTACT_PURP = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-contact-purpose";
const CS_APPLICABILITY = "http://terminology.hl7.org/CodeSystem/applicability";
const CS_COV_CLASS = "http://terminology.hl7.org/CodeSystem/coverage-class";
const CS_V2_0203 = "http://terminology.hl7.org/CodeSystem/v2-0203";
const CS_ORG_TYPE = "http://terminology.hl7.org/CodeSystem/organization-type";
const CS_CONTACT_ENT = "http://terminology.hl7.org/CodeSystem/contactentity-type";
const CS_SUB_REL = "http://terminology.hl7.org/CodeSystem/subscriber-relationship";
const CS_V3_ACT = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CS_ISO_4217 = "urn:iso:std:iso:4217";

const SYSTEMS: Tpk2SystemInput[] = [
  {
    system: CS_C4DIC_ID,
    concepts: [{ code: "payerid", pt: "Payer ID" }],
  },
  {
    system: CS_C4DIC_CONTACT,
    concepts: [
      { code: "provider", pt: "Provider Service" },
      { code: "pharma", pt: "Pharmacists" },
      { code: "virtual", pt: "Virtual Care Services" },
    ],
  },
  {
    system: CS_CONTACT_PURP,
    concepts: [
      { code: "behavioral-health", pt: "Behavioral Health" },
      { code: "nurse-line", pt: "Nurse Advice Line" },
      { code: "claims", pt: "Claims" },
      { code: "emergency", pt: "Emergency / Crisis" },
    ],
  },
  {
    system: CS_C4DIC_COPAY,
    concepts: [
      { code: "IndInDed", pt: "Individual In Network Deductible" },
      { code: "IndOutDed", pt: "Individual Out of Network Deductible" },
      { code: "FamInDed", pt: "Family In Network Deductible" },
      { code: "FamOutDed", pt: "Family Out of Network Deductible" },
      { code: "IndInMax", pt: "Individual In Network Out of Pocket Maximum" },
      { code: "IndOutMax", pt: "Individual Out of Network Out of Pocket Maximum" },
      { code: "FamInMax", pt: "Family In Network Out of Pocket Maximum" },
      { code: "FamOutMax", pt: "Family Out of Network Out of Pocket Maximum" },
      { code: "IndRxInDed", pt: "Individual Pharmacy In Network Deductible" },
      { code: "IndRxOutDed", pt: "Individual Pharmacy Out of Network Deductible" },
      { code: "FamRxInDed", pt: "Family Pharmacy In Network Deductible" },
      { code: "FamRxOutDed", pt: "Family Pharmacy Out of Network Deductible" },
      { code: "IndRxInMax", pt: "Individual Pharmacy In Network Out of Pocket Maximum" },
      { code: "IndRxOutMax", pt: "Individual Pharmacy Out of Network Out of Pocket Maximum" },
      { code: "FamRxInMax", pt: "Family Pharmacy In Network Out of Pocket Maximum" },
      { code: "FamRxOutMax", pt: "Family Pharmacy Out of Network Out of Pocket Maximum" },
      { code: "rx", pt: "Pharmacy" },
    ],
  },
  {
    system: CS_USDF_TIER,
    concepts: [
      { code: "generic", pt: "Generic" },
      { code: "preferred-brand", pt: "Preferred Brand" },
      { code: "specialty", pt: "Specialty" },
    ],
  },
  {
    system: CS_BENEFIT_TYPE,
    concepts: [
      { code: "pcp", pt: "Primary Care Visit" },
      { code: "specialist", pt: "Specialist Visit" },
      { code: "urgent-care", pt: "Urgent Care" },
      { code: "er", pt: "Emergency Room" },
      { code: "inpatient", pt: "Inpatient Hospital" },
      { code: "generic-rx", pt: "Generic Rx" },
      { code: "preferred-rx", pt: "Preferred Brand Rx" },
      { code: "specialty-rx", pt: "Specialty Rx" },
      { code: "preventive", pt: "Preventive Care" },
      { code: "mental-health", pt: "Mental Health" },
      { code: "deductible-ind", pt: "Individual Deductible" },
      { code: "deductible-fam", pt: "Family Deductible" },
      { code: "oop-max-ind", pt: "Individual Out-of-Pocket Maximum" },
      { code: "oop-max-fam", pt: "Family Out-of-Pocket Maximum" },
    ],
  },
  {
    system: CS_BENEFIT_CAT,
    concepts: [
      { code: "medical", pt: "Medical" },
      { code: "pharmacy", pt: "Pharmacy" },
      { code: "other", pt: "Other" },
    ],
  },
  {
    system: CS_COST_KIND,
    concepts: [
      { code: "copay", pt: "Copay" },
      { code: "coinsurance", pt: "Coinsurance" },
      {
        code: "deductible-then-coinsurance",
        pt: "Deductible then Coinsurance",
        fsn: "Coinsurance After Deductible",
      },
      { code: "no-charge", pt: "No Charge" },
      { code: "amount", pt: "Amount" },
      { code: "text", pt: "Text", fsn: "Description" },
    ],
  },
  {
    system: CS_PLAN_TYPE,
    concepts: [
      { code: "ppo", pt: "PPO" },
      { code: "hmo", pt: "HMO" },
      { code: "epo", pt: "EPO" },
      { code: "pos", pt: "POS" },
      { code: "hdhp", pt: "HDHP" },
      { code: "medicare-advantage", pt: "Medicare Advantage" },
      { code: "medicaid", pt: "Medicaid" },
      { code: "tricare", pt: "TRICARE" },
      { code: "dental", pt: "Dental" },
      { code: "vision", pt: "Vision" },
    ],
  },
  {
    system: CS_COV_CLASS,
    concepts: [
      { code: "group", pt: "Group" },
      { code: "subgroup", pt: "SubGroup" },
      { code: "plan", pt: "Plan" },
      { code: "rxbin", pt: "RX BIN" },
      { code: "rxpcn", pt: "RX PCN" },
      { code: "rxgroup", pt: "RX Group" },
      { code: "rxid", pt: "RX Id" },
    ],
  },
  {
    system: CS_APPLICABILITY,
    concepts: [
      { code: "in-network", pt: "In Network" },
      { code: "out-of-network", pt: "Out of Network" },
      { code: "other", pt: "Other" },
    ],
  },
  {
    system: CS_V2_0203,
    concepts: [{ code: "MB", pt: "Member Number" }],
  },
  {
    system: CS_ORG_TYPE,
    concepts: [{ code: "pay", pt: "Payer" }],
  },
  {
    system: CS_CONTACT_ENT,
    concepts: [
      { code: "PATINF", pt: "Patient" },
      { code: "PAYOR", pt: "Payor" },
    ],
  },
  {
    system: CS_SUB_REL,
    concepts: [
      { code: "self", pt: "Self" },
      { code: "spouse", pt: "Spouse" },
      { code: "child", pt: "Child" },
      { code: "parent", pt: "Parent" },
      { code: "common", pt: "Common Law Spouse" },
      { code: "injured", pt: "Injured Party" },
      { code: "other", pt: "Other" },
    ],
  },
  {
    system: CS_COPAY_TYPE,
    concepts: [
      { code: "gpvisit", pt: "GP Office Visit" },
      { code: "spvisit", pt: "Specialist Office Visit" },
      { code: "urgentcare", pt: "Urgent Care" },
      { code: "emergency", pt: "Emergency" },
      { code: "inpthosp", pt: "Inpatient Hospital" },
      { code: "deductible", pt: "Deductible" },
      { code: "maxoutofpocket", pt: "Maximum out of pocket" },
    ],
  },
  {
    system: CS_V3_ACT,
    concepts: [
      { code: "PPO", pt: "preferred provider organization policy" },
      { code: "HMO", pt: "health maintenance organization policy" },
      { code: "EHCPOL", pt: "extended healthcare" },
      { code: "POS", pt: "point of service policy" },
      { code: "HIP", pt: "health insurance plan policy" },
      { code: "MCPOL", pt: "managed care policy" },
      { code: "SUBSIDIZ", pt: "subsidized health program" },
      { code: "MILITARY", pt: "military health program" },
      { code: "DENTAL", pt: "dental care policy" },
      { code: "VISPOL", pt: "vision care policy" },
    ],
  },
  {
    system: CS_ISO_4217,
    concepts: [{ code: "USD", pt: "United States dollar" }],
  },
];

const encoded = encodeTpk2({
  packName: "c4dic-domain",
  packVersion: "1.1.0",
  systems: SYSTEMS,
  blockSize: 128,
  hasPriorityOrder: true,
});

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
