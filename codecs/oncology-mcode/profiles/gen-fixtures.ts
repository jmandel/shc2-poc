#!/usr/bin/env bun
// Generates the 4 closed-FHIR showcase examples in `codecs/oncology-mcode/examples/*.json`
// and the positive/negative profile validation fixture corpus in `codecs/oncology-mcode/profiles/fixtures/`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../../src/host.ts";
import type {
  Shc2OncologyMcodeBundle,
  Shc2OncologyMcodeBundleEntry,
  Shc2OncologyMcodeCardContents,
  Shc2OncologyMcodeCodeableConcept,
  ShlInput,
} from "../model.d.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEC_DIR = dirname(HERE);
const EXAMPLES_DIR = join(CODEC_DIR, "examples");
const POS_DIR = join(HERE, "fixtures", "positive");
const NEG_DIR = join(HERE, "fixtures", "negative");

const P = (slug: string) => `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-${slug}`;
const SNOMED = "http://snomed.info/sct";
const LOINC = "http://loinc.org";
const ICD10 = "http://hl7.org/fhir/sid/icd-10-cm";
const UCUM = "http://unitsofmeasure.org";
const HGNC = "http://www.genenames.org";
const NULL_FLAVOR = "http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
const COND_CLIN = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const COND_CAT = "http://terminology.hl7.org/CodeSystem/condition-category";
const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const FLAG_CAT = "http://terminology.hl7.org/CodeSystem/flag-category";
const PROV_SYS = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const AJCC8_METHOD: Shc2OncologyMcodeCodeableConcept = {
  coding: [
    {
      system: SNOMED,
      code: "897275008",
      display: "American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system",
    },
  ],
};

function buildBundleBuilder() {
  const entries: Shc2OncologyMcodeBundleEntry[] = [];
  const add = (resource: any): string => {
    const idx = entries.length;
    const fullUrl = `resource:${idx}`;
    entries.push({ fullUrl, resource: { ...resource, id: String(idx) } });
    return fullUrl;
  };
  const reserve = (offset: number): string => `resource:${entries.length + offset}`;
  const finish = (): Shc2OncologyMcodeBundle => ({
    resourceType: "Bundle",
    meta: { profile: [P("bundle")] },
    type: "collection",
    entry: entries,
  });
  return { add, reserve, finish, entries };
}

function buildMinimalProstate(): Shc2OncologyMcodeCardContents {
  const b = buildBundleBuilder();
  const patRef = b.add({
    resourceType: "Patient",
    meta: { profile: [P("patient")] },
    identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "ONC-1001" }],
    name: [{ family: "Chen", given: ["David"] }],
    gender: "male",
    birthDate: "1957-04-18",
  });

  const stageRef = b.reserve(1);
  const primRef = b.add({
    resourceType: "Condition",
    meta: { profile: [P("primary-cancer-condition")] },
    clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
    verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: {
      coding: [
        { system: SNOMED, code: "399068003", display: "Malignant neoplasm of prostate" },
        { system: ICD10, code: "C61" },
      ],
      text: "Prostate acinar adenocarcinoma, Gleason 3+3 (Grade Group 1)",
    },
    bodySite: [
      {
        coding: [{ system: SNOMED, code: "41216001", display: "Prostatic structure" }],
        text: "Prostatic structure",
      },
    ],
    subject: { reference: patRef },
    onsetDateTime: "2025-09-12",
    stage: [
      {
        summary: {
          coding: [{ system: SNOMED, code: "1222724007", display: "IA (AJCC)" }],
          text: "Stage IA (cT1c cN0 cM0)",
        },
        assessment: [{ reference: stageRef }],
      },
    ],
  });

  const tRef = b.reserve(1);
  const nRef = b.reserve(2);
  const mRef = b.reserve(3);
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-stage-group")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399537006", display: "Clinical TNM stage grouping" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-09-12",
    valueCodeableConcept: {
      coding: [{ system: SNOMED, code: "1222724007", display: "IA (AJCC)" }],
      text: "IA",
    },
    method: AJCC8_METHOD,
    hasMember: [{ reference: tRef }, { reference: nRef }, { reference: mRef }],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-primary-tumor")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399504009", display: "cT category" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-09-12",
    valueCodeableConcept: { text: "cT1c" },
    method: AJCC8_METHOD,
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-regional-nodes")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399534004", display: "cN category" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-09-12",
    valueCodeableConcept: { text: "cN0" },
    method: AJCC8_METHOD,
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-distant-metastases")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399387003", display: "cM category" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-09-12",
    valueCodeableConcept: { text: "cM0" },
    method: AJCC8_METHOD,
  });

  b.add({
    resourceType: "Observation",
    meta: { profile: [P("ecog-performance-status")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: LOINC, code: "89247-1", display: "ECOG Performance Status score" }] },
    subject: { reference: patRef },
    effectiveDateTime: "2026-01-20",
    valueInteger: 0,
    interpretation: [
      {
        coding: [
          {
            system: LOINC,
            code: "LA9622-7",
            display: "Fully active, able to carry on all pre-disease performance without restriction",
          },
        ],
      },
    ],
  });

  return { bundle: b.finish() };
}

function buildNsclcEgfr(opts?: { includeSurgery?: boolean; includeShlink?: boolean }): Shc2OncologyMcodeCardContents {
  const b = buildBundleBuilder();
  const orgFutureRef = b.reserve(2);
  const patRef = b.add({
    resourceType: "Patient",
    meta: { profile: [P("patient")] },
    identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5.101", value: "PT-88421" }],
    name: [{ family: "Nakamura", given: ["Kenji"] }],
    gender: "male",
    birthDate: "1962-08-24",
    managingOrganization: { reference: orgFutureRef },
  });

  const pracRef = b.add({
    resourceType: "Practitioner",
    meta: { profile: [P("practitioner")] },
    name: [{ text: "Dr. Elena Vasquez, MD" }],
  });

  b.add({
    resourceType: "Organization",
    meta: { profile: [P("organization")] },
    name: "Pacific Thoracic Oncology Center",
    telecom: [{ system: "phone", value: "+1-206-555-0148" }],
  });

  const stageRef = b.reserve(1);
  const primRef = b.add({
    resourceType: "Condition",
    meta: { profile: [P("primary-cancer-condition")] },
    clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
    verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: {
      coding: [
        { system: SNOMED, code: "254637007", display: "Non-small cell lung cancer" },
        { system: ICD10, code: "C34.11" },
      ],
      text: "Lung adenocarcinoma, acinar-predominant",
    },
    bodySite: [
      {
        extension: [
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
            valueCodeableConcept: { coding: [{ system: SNOMED, code: "24028007", display: "Right" }] },
          },
        ],
        coding: [{ system: SNOMED, code: "39607008", display: "Lung structure" }],
        text: "Right Lung structure",
      },
    ],
    subject: { reference: patRef },
    onsetDateTime: "2025-02-14",
    recorder: { reference: pracRef },
    stage: [
      {
        summary: {
          coding: [{ system: SNOMED, code: "1222838008", display: "IVA (AJCC)" }],
          text: "Stage IVA (cT2b cN2 cM1b)",
        },
        assessment: [{ reference: stageRef }],
      },
    ],
  });

  const tRef = b.reserve(1);
  const nRef = b.reserve(2);
  const mRef = b.reserve(3);
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-stage-group")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399537006", display: "Clinical TNM stage grouping" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-02-20",
    valueCodeableConcept: {
      coding: [{ system: SNOMED, code: "1222838008", display: "IVA (AJCC)" }],
      text: "IVA",
    },
    method: AJCC8_METHOD,
    hasMember: [{ reference: tRef }, { reference: nRef }, { reference: mRef }],
  });
  for (const [prof, code, disp, val] of [
    ["tnm-primary-tumor", "399504009", "cT category", "cT2b"],
    ["tnm-regional-nodes", "399534004", "cN category", "cN2"],
    ["tnm-distant-metastases", "399387003", "cM category", "cM1b"],
  ] as const) {
    b.add({
      resourceType: "Observation",
      meta: { profile: [P(prof)] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: { coding: [{ system: SNOMED, code, display: disp }] },
      subject: { reference: patRef },
      focus: [{ reference: primRef }],
      effectiveDateTime: "2025-02-20",
      valueCodeableConcept: { text: val },
      method: AJCC8_METHOD,
    });
  }

  // Secondary metastatic sites: bone, brain
  for (const [slug, icd, bodyCode, bodyDisp] of [
    ["bone", "C79.51", "272673000", "Bone structure"],
    ["brain", "C79.31", "12738006", "Brain structure"],
  ] as const) {
    b.add({
      resourceType: "Condition",
      meta: { profile: [P("secondary-cancer-condition")] },
      extension: [
        {
          url: "http://hl7.org/fhir/StructureDefinition/condition-related",
          valueReference: { reference: primRef },
        },
      ],
      clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: {
        coding: [
          { system: SNOMED, code: "128462008", display: "Metastatic malignant neoplasm" },
          { system: ICD10, code: icd },
        ],
        text: `Metastatic neoplasm of ${slug}`,
      },
      bodySite: [{ coding: [{ system: SNOMED, code: bodyCode, display: bodyDisp }], text: slug }],
      subject: { reference: patRef },
    });
  }

  // ECOG & Karnofsky
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("ecog-performance-status")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: LOINC, code: "89247-1", display: "ECOG Performance Status score" }] },
    subject: { reference: patRef },
    effectiveDateTime: "2026-03-04",
    valueInteger: 1,
    interpretation: [
      {
        coding: [
          {
            system: LOINC,
            code: "LA9623-5",
            display:
              "Restricted in physically strenuous activity but ambulatory and able to carry out work of a light or sedentary nature, e.g., light house work, office work",
          },
        ],
      },
    ],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("karnofsky-performance-status")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: LOINC, code: "89243-0", display: "Karnofsky Performance Status score" }] },
    subject: { reference: patRef },
    effectiveDateTime: "2026-03-04",
    valueInteger: 80,
  });

  // Biomarkers: EGFR (variant), PD-L1 (tumor marker), TMB (tumor marker), ALK (variant), KRAS (variant)
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("genomic-variant")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: { coding: [{ system: LOINC, code: "69548-6", display: "Genetic variant assessment" }], text: "EGFR" },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-02-25",
    valueCodeableConcept: {
      coding: [{ system: LOINC, code: "LA9633-4", display: "Present" }],
      text: "mutated",
    },
    note: [{ text: "p.L858R (exon 21)" }],
    component: [
      {
        code: { coding: [{ system: LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
        valueCodeableConcept: {
          coding: [{ system: HGNC, code: "HGNC:3236", display: "EGFR" }],
          text: "EGFR",
        },
      },
    ],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tumor-marker-test")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: [
        {
          system: LOINC,
          code: "85147-7",
          display: "PD-L1 by clone 22C3 in Tissue by Immune stain Report",
        },
      ],
      text: "PD-L1",
    },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-02-22",
    valueCodeableConcept: { coding: [{ system: SNOMED, code: "75540009", display: "High" }], text: "high" },
    note: [{ text: "TPS 70%" }],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tumor-marker-test")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: [{ system: LOINC, code: "94076-7", display: "Mutations/Megabase [# Ratio] in Tumor" }],
      text: "TMB",
    },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-02-25",
    valueCodeableConcept: { coding: [{ system: SNOMED, code: "62482003", display: "Low" }], text: "low" },
    note: [{ text: "4.2 mut/Mb" }],
  });
  for (const [gene, hgnc] of [
    ["ALK", "HGNC:427"],
    ["KRAS", "HGNC:6407"],
  ] as const) {
    b.add({
      resourceType: "Observation",
      meta: { profile: [P("genomic-variant")] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
      code: { coding: [{ system: LOINC, code: "69548-6", display: "Genetic variant assessment" }], text: gene },
      subject: { reference: patRef },
      focus: [{ reference: primRef }],
      effectiveDateTime: "2025-02-25",
      valueCodeableConcept: {
        coding: [{ system: LOINC, code: "LA9634-2", display: "Absent" }],
        text: "not-detected",
      },
      component: [
        {
          code: { coding: [{ system: LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
          valueCodeableConcept: {
            coding: [{ system: HGNC, code: hgnc, display: gene }],
            text: gene,
          },
        },
      ],
    });
  }

  // Systemic therapy regimens + irAE Flag
  b.add({
    resourceType: "MedicationStatement",
    meta: { profile: [P("medication-statement")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "363676003", display: "Palliative - procedure intent" }],
          text: "palliative",
        },
      },
    ],
    status: "active",
    medicationCodeableConcept: { text: "Osimertinib 80 mg PO daily" },
    subject: { reference: patRef },
    effectivePeriod: { start: "2025-06-02" },
    reasonReference: [{ reference: primRef }],
    note: [{ text: "Cycles completed: 10" }],
  });

  const pembroName = "Pembrolizumab + Carboplatin + Pemetrexed";
  b.add({
    resourceType: "MedicationStatement",
    meta: { profile: [P("medication-statement")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "363676003", display: "Palliative - procedure intent" }],
          text: "palliative",
        },
      },
    ],
    status: "stopped",
    statusReason: [
      {
        coding: [{ system: SNOMED, code: "407563006", display: "Treatment not tolerated" }],
        text: "toxicity",
      },
    ],
    medicationCodeableConcept: { text: pembroName },
    subject: { reference: patRef },
    effectivePeriod: { start: "2025-03-05", end: "2025-05-12" },
    reasonReference: [{ reference: primRef }],
    note: [{ text: "Cycles: 3/4" }],
  });

  b.add({
    resourceType: "Flag",
    meta: {
      profile: [P("immunotherapy-flag")],
      tag: [
        {
          system: PROV_SYS,
          code: "codec-derived",
          display: "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety",
        },
      ],
    },
    status: "active",
    category: [{ coding: [{ system: FLAG_CAT, code: "drug", display: "Drug" }] }],
    code: {
      coding: [{ system: SNOMED, code: "76334006", display: "Immunological therapy" }],
      text: `IMMUNOTHERAPY ALERT (irAE risk): ${pembroName} - Evaluate for immune-related adverse events (colitis, pneumonitis, myocarditis, hepatitis, endocrinopathy); consult oncology urgently.`,
    },
    subject: { reference: patRef },
    period: { start: "2025-03-05", end: "2025-05-12" },
    author: { reference: pracRef },
  });

  // Radiotherapy Volume + Course Summary (SBRT 2700 cGy / 3 fx)
  const volRef = b.add({
    resourceType: "BodyStructure",
    meta: { profile: [P("radiotherapy-volume")] },
    description: "Right parietal brain oligometastasis",
    patient: { reference: patRef },
  });
  b.add({
    resourceType: "Procedure",
    meta: { profile: [P("radiotherapy-course-summary")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions",
        valueUnsignedInt: 3,
      },
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume",
        extension: [
          { url: "volume", valueReference: { reference: volRef } },
          {
            url: "totalDoseDelivered",
            valueQuantity: { value: 2700, unit: "cGy", system: UCUM, code: "cGy" },
          },
          { url: "fractionsDelivered", valueUnsignedInt: 3 },
        ],
      },
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique",
        extension: [
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality",
            valueCodeableConcept: {
              coding: [{ system: SNOMED, code: "1156506007", display: "External beam radiation therapy using photons" }],
            },
          },
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique",
            valueCodeableConcept: {
              coding: [{ system: NULL_FLAVOR, code: "UNC", display: "un-encoded" }],
              text: "Stereotactic body radiation therapy (SBRT)",
            },
          },
        ],
      },
    ],
    status: "completed",
    category: { coding: [{ system: SNOMED, code: "108290001", display: "Radiation oncology AND/OR radiotherapy" }] },
    code: {
      coding: [{ system: SNOMED, code: "1217123003", display: "Radiotherapy course of treatment" }],
      text: "Stereotactic body radiation therapy (SBRT) to Right parietal brain oligometastasis",
    },
    subject: { reference: patRef },
    performedPeriod: { start: "2025-03-18", end: "2025-03-22" },
    reasonReference: [{ reference: primRef }],
    bodySite: [{ text: "Right parietal brain oligometastasis" }],
    note: [{ text: "Total dose: 27 Gy (2700 cGy) in 3 fractions (sbrt)." }],
  });

  if (opts?.includeSurgery) {
    b.add({
      resourceType: "Procedure",
      meta: { profile: [P("surgical-procedure")] },
      status: "completed",
      category: { coding: [{ system: SNOMED, code: "387713003", display: "Surgical procedure" }] },
      code: { text: "Endobronchial ultrasound mediastinal staging biopsy" },
      subject: { reference: patRef },
      performedDateTime: "2025-02-18",
      reasonReference: [{ reference: primRef }],
      outcome: {
        coding: [{ system: SNOMED, code: "55182004", display: "Surgical margin uninvolved by tumor" }],
        text: "r0-clear",
      },
    });
  }

  const shlink: ShlInput | undefined =
    opts?.includeShlink !== false
      ? {
          url: "https://lab.smarthealth.cards/demo-shl/nsclc-ngs-tumor-board.jwe",
          key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
          exp: 1805000000,
          flag: "LP",
          label: "Full NGS Genomics Panel & Tumor Board Notes",
        }
      : undefined;

  return shlink ? { bundle: b.finish(), shlink } : { bundle: b.finish() };
}

function buildBreastSurvivorship(): Shc2OncologyMcodeCardContents {
  const b = buildBundleBuilder();
  const orgFutureRef = b.reserve(2);
  const patRef = b.add({
    resourceType: "Patient",
    meta: { profile: [P("patient")] },
    identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5.102", value: "MB-44910" }],
    name: [{ family: "Alvarez", given: ["Maria", "Elena"] }],
    gender: "female",
    birthDate: "1971-11-09",
    managingOrganization: { reference: orgFutureRef },
  });
  const pracRef = b.add({
    resourceType: "Practitioner",
    meta: { profile: [P("practitioner")] },
    name: [{ text: "Dr. Priya Ramanathan, MD" }],
  });
  b.add({
    resourceType: "Organization",
    meta: { profile: [P("organization")] },
    name: "Midwest Comprehensive Breast Cancer Institute",
    telecom: [{ system: "phone", value: "+1-312-555-0192" }],
  });

  const stageRef = b.reserve(1);
  const primRef = b.add({
    resourceType: "Condition",
    meta: { profile: [P("primary-cancer-condition")] },
    clinicalStatus: { coding: [{ system: COND_CLIN, code: "remission", display: "Remission" }] },
    verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: {
      coding: [
        { system: SNOMED, code: "254837009", display: "Malignant neoplasm of breast" },
        { system: ICD10, code: "C50.412" },
      ],
      text: "Invasive ductal carcinoma, Nottingham Grade 2",
    },
    bodySite: [
      {
        extension: [
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
            valueCodeableConcept: { coding: [{ system: SNOMED, code: "7771000", display: "Left" }] },
          },
        ],
        coding: [{ system: SNOMED, code: "76752008", display: "Breast structure" }],
        text: "Left Breast structure",
      },
    ],
    subject: { reference: patRef },
    onsetDateTime: "2023-05-10",
    recorder: { reference: pracRef },
    stage: [
      {
        summary: {
          coding: [{ system: SNOMED, code: "1222766008", display: "IIA (AJCC)" }],
          text: "Stage IIA (pT2 pN0(sn) cM0)",
        },
        assessment: [{ reference: stageRef }],
      },
    ],
  });

  const tRef = b.reserve(1);
  const nRef = b.reserve(2);
  const mRef = b.reserve(3);
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-stage-group")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399588009", display: "Pathologic TNM stage grouping" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2023-06-22",
    valueCodeableConcept: {
      coding: [{ system: SNOMED, code: "1222766008", display: "IIA (AJCC)" }],
      text: "IIA",
    },
    method: AJCC8_METHOD,
    hasMember: [{ reference: tRef }, { reference: nRef }, { reference: mRef }],
  });
  for (const [prof, code, disp, val] of [
    ["tnm-primary-tumor", "384625004", "pT category", "pT2"],
    ["tnm-regional-nodes", "371494008", "pN category", "pN0(sn)"],
    ["tnm-distant-metastases", "371497001", "pM category", "cM0"],
  ] as const) {
    b.add({
      resourceType: "Observation",
      meta: { profile: [P(prof)] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: { coding: [{ system: SNOMED, code, display: disp }] },
      subject: { reference: patRef },
      focus: [{ reference: primRef }],
      effectiveDateTime: "2023-06-22",
      valueCodeableConcept: { text: val },
      method: AJCC8_METHOD,
    });
  }

  b.add({
    resourceType: "Observation",
    meta: { profile: [P("ecog-performance-status")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: LOINC, code: "89247-1", display: "ECOG Performance Status score" }] },
    subject: { reference: patRef },
    effectiveDateTime: "2026-02-18",
    valueInteger: 0,
    interpretation: [
      {
        coding: [
          {
            system: LOINC,
            code: "LA9622-7",
            display: "Fully active, able to carry on all pre-disease performance without restriction",
          },
        ],
      },
    ],
  });

  // ER+, PR+, HER2-, BRCA1-, BRCA2-
  for (const [code, disp, label, valCode, valDisp, valSlug, noteText] of [
    ["85337-4", "Estrogen receptor Ag [Presence] in Breast cancer specimen by Immune stain", "ER", "LA6576-8", "Positive", "positive", "95% strong nuclear staining"],
    ["85339-0", "Progesterone receptor Ag [Presence] in Breast cancer specimen by Immune stain", "PR", "LA6576-8", "Positive", "positive", "80% moderate-strong staining"],
    ["48676-1", "HER2 Ag [Interpretation] in Tissue", "ERBB2/HER2", "LA6577-6", "Negative", "negative", "1+ IHC (ISH non-amplified)"],
  ] as const) {
    b.add({
      resourceType: "Observation",
      meta: { profile: [P("tumor-marker-test")] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
      code: { coding: [{ system: LOINC, code, display: disp }], text: label },
      subject: { reference: patRef },
      focus: [{ reference: primRef }],
      effectiveDateTime: "2023-05-15",
      valueCodeableConcept: { coding: [{ system: LOINC, code: valCode, display: valDisp }], text: valSlug },
      note: [{ text: noteText }],
    });
  }
  for (const [gene, hgnc] of [
    ["BRCA1", "HGNC:1100"],
    ["BRCA2", "HGNC:1101"],
  ] as const) {
    b.add({
      resourceType: "Observation",
      meta: { profile: [P("genomic-variant")] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
      code: { coding: [{ system: LOINC, code: "69548-6", display: "Genetic variant assessment" }], text: gene },
      subject: { reference: patRef },
      focus: [{ reference: primRef }],
      effectiveDateTime: "2023-05-24",
      valueCodeableConcept: {
        coding: [{ system: LOINC, code: "LA9634-2", display: "Absent" }],
        text: "not-detected",
      },
      component: [
        {
          code: { coding: [{ system: LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
          valueCodeableConcept: {
            coding: [{ system: HGNC, code: hgnc, display: gene }],
            text: gene,
          },
        },
      ],
    });
  }

  // Regimens: AC-T (with cardiotoxic note!) + Letrozole
  b.add({
    resourceType: "MedicationStatement",
    meta: { profile: [P("medication-statement")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "373846009", display: "Adjuvant - intent" }],
          text: "adjuvant",
        },
      },
    ],
    status: "completed",
    medicationCodeableConcept: { text: "AC-T (Doxorubicin + Cyclophosphamide -> Paclitaxel)" },
    subject: { reference: patRef },
    effectivePeriod: { start: "2023-07-17", end: "2023-12-04" },
    reasonReference: [{ reference: primRef }],
    note: [{ text: "Cycles: 8/8" }, { text: "Cardiotoxic cumulative dose: Doxorubicin 240 mg/m2" }],
  });
  b.add({
    resourceType: "MedicationStatement",
    meta: { profile: [P("medication-statement")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "373846009", display: "Adjuvant - intent" }],
          text: "adjuvant",
        },
      },
    ],
    status: "active",
    medicationCodeableConcept: { text: "Letrozole 2.5 mg PO daily" },
    subject: { reference: patRef },
    effectivePeriod: { start: "2024-02-12" },
    reasonReference: [{ reference: primRef }],
  });

  // Radiotherapy: IMRT 5000 cGy / 25 fx
  const volRef = b.add({
    resourceType: "BodyStructure",
    meta: { profile: [P("radiotherapy-volume")] },
    description: "Left whole breast",
    patient: { reference: patRef },
  });
  b.add({
    resourceType: "Procedure",
    meta: { profile: [P("radiotherapy-course-summary")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions",
        valueUnsignedInt: 25,
      },
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume",
        extension: [
          { url: "volume", valueReference: { reference: volRef } },
          {
            url: "totalDoseDelivered",
            valueQuantity: { value: 5000, unit: "cGy", system: UCUM, code: "cGy" },
          },
          { url: "fractionsDelivered", valueUnsignedInt: 25 },
        ],
      },
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique",
        extension: [
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality",
            valueCodeableConcept: {
              coding: [{ system: SNOMED, code: "1156506007", display: "External beam radiation therapy using photons" }],
            },
          },
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique",
            valueCodeableConcept: {
              coding: [{ system: SNOMED, code: "441799006", display: "Intensity modulated radiation therapy" }],
            },
          },
        ],
      },
    ],
    status: "completed",
    category: { coding: [{ system: SNOMED, code: "108290001", display: "Radiation oncology AND/OR radiotherapy" }] },
    code: {
      coding: [{ system: SNOMED, code: "1217123003", display: "Radiotherapy course of treatment" }],
      text: "External beam radiation therapy using photons (IMRT) to Left whole breast",
    },
    subject: { reference: patRef },
    performedPeriod: { start: "2024-01-08", end: "2024-02-09" },
    reasonReference: [{ reference: primRef }],
    bodySite: [{ text: "Left whole breast" }],
    note: [{ text: "Total dose: 50 Gy (5000 cGy) in 25 fractions (external-beam-imrt)." }],
  });

  // Surgery
  b.add({
    resourceType: "Procedure",
    meta: { profile: [P("surgical-procedure")] },
    status: "completed",
    category: { coding: [{ system: SNOMED, code: "387713003", display: "Surgical procedure" }] },
    code: { text: "Left breast lumpectomy with sentinel lymph node biopsy" },
    subject: { reference: patRef },
    performedDateTime: "2023-06-14",
    reasonReference: [{ reference: primRef }],
    outcome: {
      coding: [{ system: SNOMED, code: "55182004", display: "Surgical margin uninvolved by tumor" }],
      text: "r0-clear",
    },
  });

  return { bundle: b.finish() };
}

function buildColorectalMsiH(): Shc2OncologyMcodeCardContents {
  const b = buildBundleBuilder();
  const orgFutureRef = b.reserve(2);
  const patRef = b.add({
    resourceType: "Patient",
    meta: { profile: [P("patient")] },
    identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5.103", value: "BG-70219" }],
    name: [{ family: "Okafor", given: ["Samuel"] }],
    gender: "male",
    birthDate: "1955-03-29",
    managingOrganization: { reference: orgFutureRef },
  });
  const pracRef = b.add({
    resourceType: "Practitioner",
    meta: { profile: [P("practitioner")] },
    name: [{ text: "Dr. Hannah Lindqvist, MD" }],
  });
  b.add({
    resourceType: "Organization",
    meta: { profile: [P("organization")] },
    name: "Beacon GI Oncology Center",
    telecom: [{ system: "phone", value: "+1-617-555-0164" }],
  });

  const stageRef = b.reserve(1);
  const primRef = b.add({
    resourceType: "Condition",
    meta: { profile: [P("primary-cancer-condition")] },
    clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
    verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: {
      coding: [
        { system: SNOMED, code: "363406005", display: "Malignant neoplasm of colon" },
        { system: ICD10, code: "C18.2" },
      ],
      text: "Poorly differentiated mucinous colon adenocarcinoma",
    },
    bodySite: [
      {
        extension: [
          {
            url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier",
            valueCodeableConcept: { coding: [{ system: SNOMED, code: "24028007", display: "Right" }] },
          },
        ],
        coding: [{ system: SNOMED, code: "71854001", display: "Colon structure" }],
        text: "Right Colon structure",
      },
    ],
    subject: { reference: patRef },
    onsetDateTime: "2025-07-08",
    recorder: { reference: pracRef },
    stage: [
      {
        summary: {
          coding: [{ system: SNOMED, code: "1222805004", display: "IIIB (AJCC)" }],
          text: "Stage IIIB (pT3 pN2a cM0)",
        },
        assessment: [{ reference: stageRef }],
      },
    ],
  });

  const tRef = b.reserve(1);
  const nRef = b.reserve(2);
  const mRef = b.reserve(3);
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tnm-stage-group")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: SNOMED, code: "399588009", display: "Pathologic TNM stage grouping" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-08-01",
    valueCodeableConcept: {
      coding: [{ system: SNOMED, code: "1222805004", display: "IIIB (AJCC)" }],
      text: "IIIB",
    },
    method: AJCC8_METHOD,
    hasMember: [{ reference: tRef }, { reference: nRef }, { reference: mRef }],
  });
  for (const [prof, code, disp, val] of [
    ["tnm-primary-tumor", "384625004", "pT category", "pT3"],
    ["tnm-regional-nodes", "371494008", "pN category", "pN2a"],
    ["tnm-distant-metastases", "371497001", "pM category", "cM0"],
  ] as const) {
    b.add({
      resourceType: "Observation",
      meta: { profile: [P(prof)] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: { coding: [{ system: SNOMED, code, display: disp }] },
      subject: { reference: patRef },
      focus: [{ reference: primRef }],
      effectiveDateTime: "2025-08-01",
      valueCodeableConcept: { text: val },
      method: AJCC8_METHOD,
    });
  }

  b.add({
    resourceType: "Observation",
    meta: { profile: [P("ecog-performance-status")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: { coding: [{ system: LOINC, code: "89247-1", display: "ECOG Performance Status score" }] },
    subject: { reference: patRef },
    effectiveDateTime: "2026-03-11",
    valueInteger: 1,
    interpretation: [
      {
        coding: [
          {
            system: LOINC,
            code: "LA9623-5",
            display:
              "Restricted in physically strenuous activity but ambulatory and able to carry out work of a light or sedentary nature, e.g., light house work, office work",
          },
        ],
      },
    ],
  });

  // MSI-H, BRAF p.V600E, KRAS not-detected, TMB high
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tumor-marker-test")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: [
        {
          system: LOINC,
          code: "81695-9",
          display: "Microsatellite instability [Interpretation] in Cancer specimen Qualitative",
        },
      ],
      text: "MSI",
    },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-08-04",
    valueCodeableConcept: { coding: [{ system: LOINC, code: "LA26203-2", display: "MSI-H" }], text: "msi-h" },
    note: [{ text: "MSI-H (MLH1/PMS2 loss)" }],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("genomic-variant")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: { coding: [{ system: LOINC, code: "69548-6", display: "Genetic variant assessment" }], text: "BRAF" },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-08-08",
    valueCodeableConcept: {
      coding: [{ system: LOINC, code: "LA9633-4", display: "Present" }],
      text: "mutated",
    },
    note: [{ text: "p.V600E" }],
    component: [
      {
        code: { coding: [{ system: LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
        valueCodeableConcept: {
          coding: [{ system: HGNC, code: "HGNC:1097", display: "BRAF" }],
          text: "BRAF",
        },
      },
    ],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("genomic-variant")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: { coding: [{ system: LOINC, code: "69548-6", display: "Genetic variant assessment" }], text: "KRAS" },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-08-08",
    valueCodeableConcept: {
      coding: [{ system: LOINC, code: "LA9634-2", display: "Absent" }],
      text: "not-detected",
    },
    component: [
      {
        code: { coding: [{ system: LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
        valueCodeableConcept: {
          coding: [{ system: HGNC, code: "HGNC:6407", display: "KRAS" }],
          text: "KRAS",
        },
      },
    ],
  });
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tumor-marker-test")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: [{ system: LOINC, code: "94076-7", display: "Mutations/Megabase [# Ratio] in Tumor" }],
      text: "TMB",
    },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-08-08",
    valueCodeableConcept: { coding: [{ system: SNOMED, code: "75540009", display: "High" }], text: "high" },
    note: [{ text: "28.4 mut/Mb" }],
  });

  // Pembrolizumab (active + irAE Flag) + FOLFOX (stopped for toxicity)
  const pembroName = "Pembrolizumab 200 mg IV q3w";
  b.add({
    resourceType: "MedicationStatement",
    meta: { profile: [P("medication-statement")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "373846009", display: "Adjuvant - intent" }],
          text: "adjuvant",
        },
      },
    ],
    status: "active",
    medicationCodeableConcept: { text: pembroName },
    subject: { reference: patRef },
    effectivePeriod: { start: "2025-10-14" },
    reasonReference: [{ reference: primRef }],
    note: [{ text: "Cycles: 7/17" }],
  });
  b.add({
    resourceType: "Flag",
    meta: {
      profile: [P("immunotherapy-flag")],
      tag: [
        {
          system: PROV_SYS,
          code: "codec-derived",
          display: "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety",
        },
      ],
    },
    status: "active",
    category: [{ coding: [{ system: FLAG_CAT, code: "drug", display: "Drug" }] }],
    code: {
      coding: [{ system: SNOMED, code: "76334006", display: "Immunological therapy" }],
      text: `IMMUNOTHERAPY ALERT (irAE risk): ${pembroName} - Evaluate for immune-related adverse events (colitis, pneumonitis, myocarditis, hepatitis, endocrinopathy); consult oncology urgently.`,
    },
    subject: { reference: patRef },
    period: { start: "2025-10-14" },
    author: { reference: pracRef },
  });
  b.add({
    resourceType: "MedicationStatement",
    meta: { profile: [P("medication-statement")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "373846009", display: "Adjuvant - intent" }],
          text: "adjuvant",
        },
      },
    ],
    status: "stopped",
    statusReason: [
      {
        coding: [{ system: SNOMED, code: "407563006", display: "Treatment not tolerated" }],
        text: "toxicity",
      },
    ],
    medicationCodeableConcept: { text: "FOLFOX (Oxaliplatin + Leucovorin + 5-FU)" },
    subject: { reference: patRef },
    effectivePeriod: { start: "2025-08-25", end: "2025-09-29" },
    reasonReference: [{ reference: primRef }],
    note: [{ text: "Cycles: 3/12" }],
  });

  // Surgery
  b.add({
    resourceType: "Procedure",
    meta: { profile: [P("surgical-procedure")] },
    status: "completed",
    category: { coding: [{ system: SNOMED, code: "387713003", display: "Surgical procedure" }] },
    code: { text: "Laparoscopic right hemicolectomy with D3 lymphadenectomy" },
    subject: { reference: patRef },
    performedDateTime: "2025-07-24",
    reasonReference: [{ reference: primRef }],
    outcome: {
      coding: [{ system: SNOMED, code: "55182004", display: "Surgical margin uninvolved by tumor" }],
      text: "r0-clear",
    },
  });

  return { bundle: b.finish() };
}

function buildRemissionNonTnmDiseaseStatusQty(): Shc2OncologyMcodeBundle {
  const b = buildBundleBuilder();
  const patRef = b.add({
    resourceType: "Patient",
    meta: { profile: [P("patient")] },
    identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "ONC-2026" }],
    name: [{ family: "M", given: ["Jenny"] }],
    gender: "female",
    birthDate: "1965-01-01",
  });

  const stageRef = b.reserve(1);
  const primRef = b.add({
    resourceType: "Condition",
    meta: { profile: [P("primary-cancer-condition")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior",
        valueCodeableConcept: {
          coding: [
            {
              system: SNOMED,
              code: "82711006",
              display: "Infiltrating duct carcinoma (morphologic abnormality)",
            },
          ],
        },
      },
    ],
    clinicalStatus: { coding: [{ system: COND_CLIN, code: "remission", display: "Remission" }] },
    verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: {
      coding: [
        { system: SNOMED, code: "363443007", display: "Malignant neoplasm of ovary" },
        { system: ICD10, code: "C56.9" },
      ],
      text: "High-grade serous ovarian carcinoma",
    },
    bodySite: [
      {
        coding: [{ system: SNOMED, code: "15497006", display: "Ovarian structure" }],
        text: "Ovarian structure",
      },
    ],
    subject: { reference: patRef },
    onsetDateTime: "2024-03-16",
    stage: [
      {
        summary: {
          coding: [
            {
              system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl",
              code: "C96256",
              display: "FIGO Stage IIIA",
            },
          ],
        },
        assessment: [{ reference: stageRef }],
      },
    ],
  });

  // Non-TNM mcode-cancer-stage (FIGO Stage IIIA)
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("cancer-stage")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
    code: {
      coding: [
        {
          system: SNOMED,
          code: "385361009",
          display: "International Federation of Gynecology and Obstetrics stage for gynecological malignancy (observable entity)",
        },
      ],
    },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2024-04-01",
    valueCodeableConcept: {
      coding: [
        {
          system: "http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl",
          code: "C96256",
          display: "FIGO Stage IIIA",
        },
      ],
    },
    method: {
      coding: [
        {
          system: SNOMED,
          code: "106250008",
          display: "International Federation of Gynecology and Obstetrics staging system for cervical carcinoma (tumor staging)",
        },
      ],
    },
  });

  // Secondary cancer Condition with non-active clinicalStatus (resolved!)
  b.add({
    resourceType: "Condition",
    meta: { profile: [P("secondary-cancer-condition")] },
    extension: [
      {
        url: "http://hl7.org/fhir/StructureDefinition/condition-related",
        valueReference: { reference: primRef },
      },
    ],
    clinicalStatus: { coding: [{ system: COND_CLIN, code: "resolved", display: "Resolved" }] },
    verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: {
      coding: [
        { system: SNOMED, code: "128462008", display: "Metastatic malignant neoplasm" },
        { system: ICD10, code: "C78.6" },
      ],
      text: "Metastatic neoplasm of peritoneum",
    },
    bodySite: [
      {
        coding: [
          { system: SNOMED, code: "15425007", display: "Structure of serous membrane of peritoneum" },
        ],
        text: "peritoneum",
      },
    ],
    subject: { reference: patRef },
  });

  // Cancer Disease Status Observation (mcode-cancer-disease-status, LOINC 97509-4)
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("cancer-disease-status")] },
    extension: [
      {
        url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type",
        valueCodeableConcept: {
          coding: [{ system: SNOMED, code: "363679005", display: "Imaging (procedure)" }],
        },
      },
    ],
    status: "final",
    code: { coding: [{ system: LOINC, code: "97509-4", display: "Cancer Disease Progression" }] },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2025-11-01",
    valueCodeableConcept: {
      coding: [{ system: SNOMED, code: "268910001", display: "Patient's condition improved (finding)" }],
    },
  });

  // Quantitative TumorMarkerTest (TMB 14.5 mut/Mb + High interpretation)
  b.add({
    resourceType: "Observation",
    meta: { profile: [P("tumor-marker-test")] },
    status: "final",
    category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
    code: {
      coding: [{ system: LOINC, code: "94076-7", display: "Mutations/Megabase [# Ratio] in Tumor" }],
      text: "TMB",
    },
    subject: { reference: patRef },
    focus: [{ reference: primRef }],
    effectiveDateTime: "2024-04-05",
    valueQuantity: {
      value: 14.5,
      unit: "mut/Mb",
      system: UCUM,
      code: "1/1000000{Base}",
    },
    interpretation: [
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
            code: "H",
            display: "High",
          },
        ],
      },
    ],
  });

  return b.finish();
}

function rewriteToUrnUuid(bundle: Shc2OncologyMcodeBundle): Shc2OncologyMcodeBundle {
  const clone = structuredClone(bundle);
  const map = new Map<string, string>();
  for (let i = 0; i < clone.entry.length; i++) {
    const oldUrl = clone.entry[i]!.fullUrl;
    const hex = String(i + 1).padStart(12, "0");
    const uuid = `urn:uuid:00000000-0000-4000-8000-${hex}`;
    map.set(oldUrl, uuid);
    clone.entry[i]!.fullUrl = uuid;
    delete clone.entry[i]!.resource.id;
  }
  const replaceRefs = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const el of node) replaceRefs(el);
      return;
    }
    if (typeof node.reference === "string" && map.has(node.reference)) {
      node.reference = map.get(node.reference)!;
    }
    for (const v of Object.values(node)) replaceRefs(v);
  };
  replaceRefs(clone);
  clone.identifier = { system: "urn:ietf:rfc:3986", value: "urn:uuid:7a8f2c10-4b3e-4e92-9f11-1c82b0a94001" };
  clone.timestamp = "2026-01-20T14:30:00Z";
  return clone;
}

async function main() {
  mkdirSync(EXAMPLES_DIR, { recursive: true });
  mkdirSync(POS_DIR, { recursive: true });
  mkdirSync(NEG_DIR, { recursive: true });

  const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "oncology-mcode.wasm")));
  const wasmMod = await WebAssembly.compile(wasmBytes);

  const examples: [string, Shc2OncologyMcodeCardContents][] = [
    ["minimal-early-prostate.json", buildMinimalProstate()],
    ["nsclc-egfr-targeted.json", buildNsclcEgfr({ includeShlink: true })],
    ["breast-cancer-survivorship.json", buildBreastSurvivorship()],
    ["colorectal-msi-h-immunotherapy.json", buildColorectalMsiH()],
  ];

  for (const [name, card] of examples) {
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(card));
    if (enc.status !== 0) {
      throw new Error(`Example ${name} failed shc_encode: ${enc.text}`);
    }
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    if (dec.status !== 0) {
      throw new Error(`Example ${name} failed shc_decode: ${dec.text}`);
    }
    const enc2 = await callCodecExport(wasmMod, "shc_encode", dec.text);
    if (enc2.status !== 0 || Buffer.compare(enc.bytes, enc2.bytes) !== 0) {
      throw new Error(`Example ${name} failed bit-for-bit idempotence!`);
    }
    const canonical = JSON.parse(dec.text);
    writeFileSync(join(EXAMPLES_DIR, name), `${JSON.stringify(canonical, null, 2)}\n`);
    console.log(`Wrote example ${name}: ${enc.bytes.length} B wire (${canonical.bundle.entry.length} entries)`);
  }

  // Positive fixtures (3)
  const posComprehensive = buildNsclcEgfr({ includeSurgery: true, includeShlink: false }).bundle;
  const posMinimalUuid = rewriteToUrnUuid(buildMinimalProstate().bundle);
  const posRemissionNonTnm = buildRemissionNonTnmDiseaseStatusQty();
  writeFileSync(
    join(POS_DIR, "pos-nsclc-comprehensive-resource-n.json"),
    `${JSON.stringify(posComprehensive, null, 2)}\n`,
  );
  writeFileSync(
    join(POS_DIR, "pos-minimal-prostate-uuid.json"),
    `${JSON.stringify(posMinimalUuid, null, 2)}\n`,
  );
  writeFileSync(
    join(POS_DIR, "pos-remission-non-tnm-disease-status-qty.json"),
    `${JSON.stringify(posRemissionNonTnm, null, 2)}\n`,
  );
  console.log("Wrote 3 positive fixtures");

  // Negative fixtures (10)
  const baseNeg = () => structuredClone(posComprehensive) as any;

  // 1. Two Patients
  {
    const b = baseNeg();
    const p2 = structuredClone(b.entry[0].resource);
    p2.id = "99";
    b.entry.push({ fullUrl: "resource:99", resource: p2 });
    writeFileSync(join(NEG_DIR, "neg-two-patients.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 2. entered-in-error MedicationStatement
  {
    const b = baseNeg();
    const med = b.entry.find((e: any) => e.resource.resourceType === "MedicationStatement");
    med.resource.status = "entered-in-error";
    writeFileSync(join(NEG_DIR, "neg-entered-in-error-med.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 3. Patient.telecom
  {
    const b = baseNeg();
    b.entry[0].resource.telecom = [{ system: "phone", value: "+1-206-555-0199" }];
    writeFileSync(join(NEG_DIR, "neg-patient-telecom.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 4. Contained resource
  {
    const b = baseNeg();
    const cond = b.entry.find((e: any) => e.resource.resourceType === "Condition");
    cond.resource.contained = [{ resourceType: "Practitioner", id: "c1", name: [{ text: "Dr. Ghost" }] }];
    writeFileSync(join(NEG_DIR, "neg-contained-resource.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 5. Unsupported entry resourceType
  {
    const b = baseNeg();
    b.entry.push({
      fullUrl: "resource:98",
      resource: {
        resourceType: "AllergyIntolerance",
        id: "98",
        clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }] },
        patient: { reference: "resource:0" },
      },
    });
    writeFileSync(join(NEG_DIR, "neg-unsupported-entry.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 6. Primitive extension on Patient._birthDate
  {
    const b = baseNeg();
    b.entry[0].resource._birthDate = {
      extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
    };
    writeFileSync(join(NEG_DIR, "neg-primitive-extension.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 7. Dangling reference
  {
    const b = baseNeg();
    const cond = b.entry.find((e: any) => e.resource.resourceType === "Condition");
    cond.resource.subject.reference = "resource:999";
    writeFileSync(join(NEG_DIR, "neg-dangling-reference.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 8. Unauthorized extension on Patient
  {
    const b = baseNeg();
    b.entry[0].resource.extension = [
      { url: "https://example.org/fhir/StructureDefinition/custom-tag", valueString: "unauthorized" },
    ];
    writeFileSync(join(NEG_DIR, "neg-unauthorized-extension.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 9. TNM Stage Group using invalid component[] instead of hasMember[]
  {
    const b = baseNeg();
    const sg = b.entry.find((e: any) => e.resource.meta?.profile?.[0]?.includes("tnm-stage-group"));
    sg.resource.component = [
      {
        code: { coding: [{ system: LOINC, code: "21905-5", display: "Primary tumor.clinical [Class] Cancer" }] },
        valueCodeableConcept: { text: "cT2b" },
      },
    ];
    writeFileSync(join(NEG_DIR, "neg-tnm-component-instead-of-hasmember.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 10. Radiotherapy doseDeliveredToVolume missing required volume sub-extension
  {
    const b = baseNeg();
    const rt = b.entry.find((e: any) => e.resource.meta?.profile?.[0]?.includes("radiotherapy-course-summary"));
    const doseExt = rt.resource.extension.find((x: any) => x.url.includes("dose-delivered-to-volume"));
    doseExt.extension = doseExt.extension.filter((s: any) => s.url !== "volume");
    writeFileSync(join(NEG_DIR, "neg-radiotherapy-missing-volume.json"), `${JSON.stringify(b, null, 2)}\n`);
  }
  // 11. CancerDiseaseStatus carrying forbidden Observation.category
  {
    const b = structuredClone(posRemissionNonTnm) as any;
    const ds = b.entry.find((e: any) => e.resource.meta?.profile?.[0]?.includes("cancer-disease-status"));
    ds.resource.category = [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }];
    writeFileSync(join(NEG_DIR, "neg-disease-status-with-category.json"), `${JSON.stringify(b, null, 2)}\n`);
  }

  console.log("Wrote 11 negative fixtures");
}

await main();
