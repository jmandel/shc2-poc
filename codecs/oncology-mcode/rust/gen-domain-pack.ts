#!/usr/bin/env bun
/**
 * Deterministic Tier-3 mCODE 4.0.0 Oncology (`TPK2` v2) Domain Pack generator.
 *
 * Compiles official mCODE 4.0.0 SNOMED CT, LOINC, ICD-10-CM, HGNC, and HL7 THO concepts
 * into `codecs/oncology-mcode/rust/core/assets/oncology-mcode.tpk.br` (~1.8 KiB Br11).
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
    : join(HERE, "core", "assets", "oncology-mcode.tpk.br");

const CS_SNOMED = "http://snomed.info/sct";
const CS_LOINC = "http://loinc.org";
const CS_ICD10 = "http://hl7.org/fhir/sid/icd-10-cm";
const CS_HGNC = "http://www.genenames.org";
const CS_COND_CLIN = "http://terminology.hl7.org/CodeSystem/condition-clinical";

const SYSTEMS: Tpk2SystemInput[] = [
  {
    system: CS_SNOMED,
    concepts: [
      // Primary cancer sites (24)
      { code: "254837009", pt: "Malignant neoplasm of breast" },
      { code: "254637007", pt: "Non-small cell lung cancer" },
      { code: "254632001", pt: "Small cell carcinoma of lung" },
      { code: "363406005", pt: "Malignant neoplasm of colon" },
      { code: "399068003", pt: "Malignant neoplasm of prostate" },
      { code: "372244006", pt: "Malignant melanoma" },
      { code: "363418001", pt: "Malignant neoplasm of pancreas" },
      { code: "363443007", pt: "Malignant neoplasm of ovary" },
      { code: "254878006", pt: "Endometrial carcinoma" },
      { code: "399326009", pt: "Malignant neoplasm of urinary bladder" },
      { code: "93849006", pt: "Primary malignant neoplasm of kidney" },
      { code: "363478007", pt: "Malignant neoplasm of thyroid gland" },
      { code: "109979007", pt: "B-cell lymphoma" },
      { code: "118599009", pt: "Hodgkin's disease" },
      { code: "91861009", pt: "Acute myeloid leukemia, disease" },
      { code: "51092000", pt: "B-cell chronic lymphocytic leukemia/small lymphocytic lymphoma" },
      { code: "109989006", pt: "Multiple myeloma" },
      { code: "393563007", pt: "Glioblastoma multiforme" },
      { code: "255056009", pt: "Malignant neoplasm of head and/or neck" },
      { code: "363349007", pt: "Malignant neoplasm of stomach" },
      { code: "363402007", pt: "Malignant neoplasm of esophagus" },
      { code: "109841003", pt: "Hepatocellular carcinoma" },
      { code: "424413001", pt: "Sarcoma" },
      { code: "363346000", pt: "Malignant neoplastic disease" },
      // Staging & TNM codes (10)
      { code: "399537006", pt: "Clinical TNM stage grouping" },
      { code: "399588009", pt: "Pathologic TNM stage grouping" },
      { code: "399504009", pt: "cT category" },
      { code: "399534004", pt: "cN category" },
      { code: "399387003", pt: "cM category" },
      { code: "384625004", pt: "pT category" },
      { code: "371494008", pt: "pN category" },
      { code: "371497001", pt: "pM category" },
      { code: "897275008", pt: "American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system" },
      { code: "128462008", pt: "Metastatic malignant neoplasm" },
      // AJCC Stage Groups (15, with dual FSN for upstream mCODE bundles)
      { code: "1222605001", pt: "0 (AJCC)", fsn: "American Joint Committee on Cancer stage 0 (qualifier value)" },
      { code: "1222723001", pt: "I (AJCC)", fsn: "American Joint Committee on Cancer stage I (qualifier value)" },
      { code: "1222724007", pt: "IA (AJCC)", fsn: "American Joint Committee on Cancer stage IA (qualifier value)" },
      { code: "1222728005", pt: "IB (AJCC)", fsn: "American Joint Committee on Cancer stage IB (qualifier value)" },
      { code: "1222765007", pt: "II (AJCC)", fsn: "American Joint Committee on Cancer stage II (qualifier value)" },
      { code: "1222766008", pt: "IIA (AJCC)", fsn: "American Joint Committee on Cancer stage IIA (qualifier value)" },
      { code: "1222769001", pt: "IIB (AJCC)", fsn: "American Joint Committee on Cancer stage IIB (qualifier value)" },
      { code: "1222801008", pt: "III (AJCC)", fsn: "American Joint Committee on Cancer stage III (qualifier value)" },
      { code: "1222802001", pt: "IIIA (AJCC)", fsn: "American Joint Committee on Cancer stage IIIA (qualifier value)" },
      { code: "1222805004", pt: "IIIB (AJCC)", fsn: "American Joint Committee on Cancer stage IIIB (qualifier value)" },
      { code: "1222806003", pt: "IIIC (AJCC)", fsn: "American Joint Committee on Cancer stage IIIC (qualifier value)" },
      { code: "1222837003", pt: "IV (AJCC)", fsn: "American Joint Committee on Cancer stage IV (qualifier value)" },
      { code: "1222838008", pt: "IVA (AJCC)", fsn: "American Joint Committee on Cancer stage IVA (qualifier value)" },
      { code: "1222841004", pt: "IVB (AJCC)", fsn: "American Joint Committee on Cancer stage IVB (qualifier value)" },
      { code: "1356744002", pt: "Occult carcinoma (AJCC)", fsn: "American Joint Committee on Cancer stage Occult (qualifier value)" },
      // Common official mCODE 4.0.0 AJCC T/N/M Category SNOMED qualifiers
      { code: "1228889001", pt: "cT1 (AJCC)", fsn: "American Joint Committee on Cancer cT1 (qualifier value)" },
      { code: "1228895000", pt: "cT1a (AJCC)", fsn: "American Joint Committee on Cancer cT1a (qualifier value)" },
      { code: "1228899006", pt: "cT1b (AJCC)", fsn: "American Joint Committee on Cancer cT1b (qualifier value)" },
      { code: "1228904006", pt: "cT1c (AJCC)", fsn: "American Joint Committee on Cancer cT1c (qualifier value)" },
      { code: "1228929004", pt: "cT2 (AJCC)", fsn: "American Joint Committee on Cancer cT2 (qualifier value)" },
      { code: "1228931008", pt: "cT2a (AJCC)", fsn: "American Joint Committee on Cancer cT2a (qualifier value)" },
      { code: "1228934000", pt: "cT2b (AJCC)", fsn: "American Joint Committee on Cancer cT2b (qualifier value)" },
      { code: "1228938002", pt: "cT3 (AJCC)", fsn: "American Joint Committee on Cancer cT3 (qualifier value)" },
      { code: "1228944003", pt: "cT4 (AJCC)", fsn: "American Joint Committee on Cancer cT4 (qualifier value)" },
      { code: "1229967007", pt: "cN0 (AJCC)", fsn: "American Joint Committee on Cancer cN0 (qualifier value)" },
      { code: "1229973008", pt: "cN1 (AJCC)", fsn: "American Joint Committee on Cancer cN1 (qualifier value)" },
      { code: "1229978004", pt: "cN2 (AJCC)", fsn: "American Joint Committee on Cancer cN2 (qualifier value)" },
      { code: "1229984001", pt: "cN3 (AJCC)", fsn: "American Joint Committee on Cancer cN3 (qualifier value)" },
      { code: "1229901006", pt: "cM0 (AJCC)", fsn: "American Joint Committee on Cancer cM0 (qualifier value)" },
      { code: "1229903009", pt: "cM1 (AJCC)", fsn: "American Joint Committee on Cancer cM1 (qualifier value)" },
      { code: "1229904003", pt: "cM1a (AJCC)", fsn: "American Joint Committee on Cancer cM1a (qualifier value)" },
      { code: "1229907005", pt: "cM1b (AJCC)", fsn: "American Joint Committee on Cancer cM1b (qualifier value)" },
      { code: "1229910003", pt: "cM1c (AJCC)", fsn: "American Joint Committee on Cancer cM1c (qualifier value)" },
      { code: "1228950008", pt: "pT1 (AJCC)", fsn: "American Joint Committee on Cancer pT1 (qualifier value)" },
      { code: "1228957006", pt: "pT1c (AJCC)", fsn: "American Joint Committee on Cancer pT1c (qualifier value)" },
      { code: "1229852009", pt: "pT2 (AJCC)", fsn: "American Joint Committee on Cancer pT2 (qualifier value)" },
      { code: "1229859000", pt: "pT3 (AJCC)", fsn: "American Joint Committee on Cancer pT3 (qualifier value)" },
      { code: "1229947003", pt: "pN0 (AJCC)", fsn: "American Joint Committee on Cancer pN0 (qualifier value)" },
      { code: "1229951001", pt: "pN1 (AJCC)", fsn: "American Joint Committee on Cancer pN1 (qualifier value)" },
      { code: "1229952008", pt: "pN1a (AJCC)", fsn: "American Joint Committee on Cancer pN1a (qualifier value)" },
      { code: "1229957002", pt: "pN2 (AJCC)", fsn: "American Joint Committee on Cancer pN2 (qualifier value)" },
      { code: "1229916000", pt: "pM0 (AJCC)", fsn: "American Joint Committee on Cancer pM0 (qualifier value)" },
      { code: "1229917009", pt: "pM1 (AJCC)", fsn: "American Joint Committee on Cancer pM1 (qualifier value)" },
      // Lateralities (4)
      { code: "7771000", pt: "Left" },
      { code: "24028007", pt: "Right" },
      { code: "51440002", pt: "Right and left" },
      { code: "399488007", pt: "Midline" },
      // Disease statuses (4)
      { code: "268910001", pt: "Patient's condition improved (finding)" },
      { code: "359746009", pt: "Patient's condition stable (finding)" },
      { code: "271299001", pt: "Patient's condition worsened (finding)" },
      { code: "709137006", pt: "Patient condition undetermined (finding)" },
      // Therapy intents (5)
      { code: "373808002", pt: "Curative - procedure intent" },
      { code: "373846009", pt: "Adjuvant - intent" },
      { code: "373847000", pt: "Neoadjuvant intent" },
      { code: "363676003", pt: "Palliative - procedure intent" },
      { code: "399707004", pt: "Supportive - procedure intent" },
      // Therapy stop reasons (5)
      { code: "407563006", pt: "Treatment not tolerated" },
      { code: "266721009", pt: "Absent response to treatment" },
      { code: "105480006", pt: "Refusal of treatment by patient" },
      { code: "182992009", pt: "Treatment completed" },
      { code: "385655000", pt: "Suspended" },
      // Tumor marker SNOMED statuses (5)
      { code: "75540009", pt: "High" },
      { code: "62482003", pt: "Low" },
      { code: "42425007", pt: "Equivocal" },
      { code: "17621005", pt: "Normal" },
      { code: "10828004", pt: "Positive" },
      // Surgical margins (4)
      { code: "55182004", pt: "Surgical margin uninvolved by tumor" },
      { code: "1222639002", pt: "R1 (AJCC)" },
      { code: "1222640000", pt: "R2 (AJCC)" },
      { code: "261665006", pt: "Unknown" },
      // Radiotherapy / Surgery / Flag (12)
      { code: "1217123003", pt: "Radiotherapy course of treatment" },
      { code: "108290001", pt: "Radiation oncology AND/OR radiotherapy" },
      { code: "387713003", pt: "Surgical procedure" },
      { code: "76334006", pt: "Immunological therapy" },
      { code: "1156506007", pt: "External beam radiation therapy using photons" },
      { code: "441799006", pt: "Intensity modulated radiation therapy" },
      { code: "10611004", pt: "External beam radiation therapy protons" },
      { code: "1156528007", pt: "External beam radiation therapy using particle spot scanning technique" },
      { code: "394902000", pt: "High dose brachytherapy" },
      { code: "384692006", pt: "Intracavitary brachytherapy" },
      { code: "440252007", pt: "Administration of radiopharmaceutical" },
      { code: "16560241000119104", pt: "Oral radionuclide therapy" },
      // Additional official mCODE 4.0.0 radiotherapy technique & morphology codes
      { code: "1156530009", pt: "Volumetric Modulated Arc Therapy (procedure)" },
      { code: "82711006", pt: "Infiltrating duct carcinoma (morphologic abnormality)" },
      { code: "353431000119107", pt: "Primary malignant neoplasm of female left breast (disorder)" },
    ],
  },
  {
    system: CS_LOINC,
    concepts: [
      { code: "69548-6", pt: "Genetic variant assessment" },
      { code: "48018-6", pt: "Gene studied [ID]" },
      { code: "97509-4", pt: "Cancer Disease Progression" },
      { code: "89247-1", pt: "ECOG Performance Status score" },
      { code: "89243-0", pt: "Karnofsky Performance Status score" },
      { code: "48676-1", pt: "HER2 Ag [Interpretation] in Tissue" },
      { code: "85337-4", pt: "Estrogen receptor Ag [Presence] in Breast cancer specimen by Immune stain" },
      { code: "85339-0", pt: "Progesterone receptor Ag [Presence] in Breast cancer specimen by Immune stain" },
      { code: "85147-7", pt: "PD-L1 by clone 22C3 in Tissue by Immune stain Report" },
      { code: "81695-9", pt: "Microsatellite instability [Interpretation] in Cancer specimen Qualitative" },
      { code: "94076-7", pt: "Mutations/Megabase [# Ratio] in Tumor" },
      { code: "LA9633-4", pt: "Present" },
      { code: "LA9634-2", pt: "Absent" },
      { code: "LA11884-6", pt: "Indeterminate" },
      { code: "LA18198-4", pt: "No call" },
      { code: "LA6576-8", pt: "Positive" },
      { code: "LA6577-6", pt: "Negative" },
      { code: "LA26203-2", pt: "MSI-H" },
      { code: "LA14122-8", pt: "Stable" },
    ],
  },
  {
    system: CS_HGNC,
    concepts: [
      { code: "HGNC:3236", pt: "EGFR" },
      { code: "HGNC:427", pt: "ALK" },
      { code: "HGNC:6407", pt: "KRAS" },
      { code: "HGNC:1097", pt: "BRAF" },
      { code: "HGNC:1100", pt: "BRCA1" },
      { code: "HGNC:1101", pt: "BRCA2" },
      { code: "HGNC:8031", pt: "NTRK1" },
      { code: "HGNC:10261", pt: "ROS1" },
      { code: "HGNC:9967", pt: "RET" },
      { code: "HGNC:7029", pt: "MET" },
      { code: "HGNC:8975", pt: "PIK3CA" },
      { code: "HGNC:11998", pt: "TP53" },
      { code: "HGNC:5382", pt: "IDH1" },
      { code: "HGNC:7059", pt: "MGMT" },
    ],
  },
  {
    system: CS_COND_CLIN,
    concepts: [
      { code: "active", pt: "Active" },
      { code: "recurrence", pt: "Recurrence" },
      { code: "relapse", pt: "Relapse" },
      { code: "inactive", pt: "Inactive" },
      { code: "remission", pt: "Remission" },
      { code: "resolved", pt: "Resolved" },
    ],
  },
  {
    system: CS_ICD10,
    concepts: [
      { code: "C50.9", pt: "C50.9" },
      { code: "C34.90", pt: "C34.90" },
      { code: "C18.9", pt: "C18.9" },
      { code: "C61", pt: "C61" },
      { code: "C79.51", pt: "C79.51" },
      { code: "C78.7", pt: "C78.7" },
      { code: "C79.31", pt: "C79.31" },
      { code: "C78.00", pt: "C78.00" },
    ],
  },
];

const encoded = encodeTpk2({
  packName: "oncology-mcode-domain",
  packVersion: "3.0.0",
  systems: SYSTEMS,
  blockSize: 128,
  hasPriorityOrder: true,
});

const reader = new Tpk2Reader(encoded.bytes);
if (reader.totalConcepts !== encoded.conceptCount) {
  throw new Error(`Unexpected concept count: ${encoded.conceptCount}`);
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
  `Wrote ${OUT_BR}: ${encoded.systemCount} systems, ${encoded.conceptCount} concepts, raw=${encoded.bytes.length} B, br11=${br.length} B`,
);
