// Sender-side HL7 FHIR R4 Pharmacogenomics / Genomics Reporting STU3 Bundle
// (`hl7.fhir.uv.genomics-reporting#3.0.0`) -> closed `Shc2PgxCpicCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  truncateUtf8,
  utf8ByteLength,
  validateSinglePatientScope,
  type BundleRefMap,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type IndexedBundleEntry,
} from "../../src/from-bundle.ts";
import type {
  Shc2PgxCpicAnnotation,
  Shc2PgxCpicBundle,
  Shc2PgxCpicBundleEntry,
  Shc2PgxCpicCardContents,
  Shc2PgxCpicCodeableConcept,
  Shc2PgxCpicGenomicReport,
  Shc2PgxCpicGenotype,
  Shc2PgxCpicHumanName,
  Shc2PgxCpicMedicationAssessedComponent,
  Shc2PgxCpicOrganization,
  Shc2PgxCpicPatient,
  Shc2PgxCpicPhenotype,
  Shc2PgxCpicPhenotypeInterpretation,
  Shc2PgxCpicPhenotypeValue,
  Shc2PgxCpicPredictedImplicationComponent,
  Shc2PgxCpicProvenanceTag,
  Shc2PgxCpicSeverityInterpretation,
  Shc2PgxCpicTherapeuticImplication,
  Shc2PgxCpicTherapeuticImplicationComponent,
} from "./types.ts";

/** Canonical URL of the closed SHC2 PGx-CPIC Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_PGX_CPIC_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle";
const SHC2_PGX_CPIC_PATIENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-patient";
const SHC2_PGX_CPIC_ORG_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-organization";
const SHC2_PGX_CPIC_REPORT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report";
const SHC2_PGX_CPIC_GENOTYPE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype";

const SYS_LOINC = "http://loinc.org";
const SYS_HGNC = "http://www.genenames.org";
const SYS_V2_0074 = "http://terminology.hl7.org/CodeSystem/v2-0074";
const SYS_OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const SYS_CPIC_DIP = "https://cpicpgx.org/diplotype";
const SYS_TBD_CS = "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";

const MAX_CUSTOM_GENES = 16;

interface BuiltinGeneSpec {
  index: number;
  gene: string;
  slug: string;
  hgncId: string;
  hgncSymbol: string;
  diplotypes: ReadonlySet<string>;
}

const BUILTIN_GENES: readonly BuiltinGeneSpec[] = [
  {
    index: 0,
    gene: "CYP2C19",
    slug: "cyp2c19",
    hgncId: "HGNC:2621",
    hgncSymbol: "CYP2C19",
    diplotypes: new Set([
      "*1/*1",
      "*1/*2",
      "*1/*3",
      "*2/*2",
      "*2/*3",
      "*3/*3",
      "*1/*17",
      "*17/*17",
      "*2/*17",
      "*3/*17",
      "*1/*4",
      "*2/*4",
      "*4/*4",
      "*1/*8",
      "*1/*38",
    ]),
  },
  {
    index: 1,
    gene: "CYP2D6",
    slug: "cyp2d6",
    hgncId: "HGNC:2625",
    hgncSymbol: "CYP2D6",
    diplotypes: new Set([
      "*1/*1",
      "*1/*2",
      "*2/*2",
      "*1/*4",
      "*1/*5",
      "*1/*3",
      "*1/*6",
      "*1/*9",
      "*1/*10",
      "*1/*41",
      "*2/*4",
      "*2/*5",
      "*4/*10",
      "*4/*41",
      "*10/*10",
      "*10/*41",
      "*41/*41",
      "*4/*4",
      "*4/*5",
      "*3/*4",
      "*4/*6",
      "*5/*5",
      "*3/*5",
      "*1/*1xN",
      "*1/*2xN",
      "*2/*2xN",
      "*1xN/*2",
      "*1/*17",
      "*1/*29",
      "*17/*17",
      "*4/*17",
    ]),
  },
  {
    index: 2,
    gene: "CYP2C9",
    slug: "cyp2c9",
    hgncId: "HGNC:2623",
    hgncSymbol: "CYP2C9",
    diplotypes: new Set([
      "*1/*1",
      "*1/*2",
      "*1/*3",
      "*2/*2",
      "*2/*3",
      "*3/*3",
      "*1/*5",
      "*1/*6",
      "*1/*8",
      "*1/*11",
      "*2/*8",
      "*3/*5",
      "*3/*6",
      "*8/*8",
      "*3/*8",
    ]),
  },
  {
    index: 3,
    gene: "VKORC1",
    slug: "vkorc1",
    hgncId: "HGNC:23663",
    hgncSymbol: "VKORC1",
    diplotypes: new Set(["G/G", "G/A", "A/A"]),
  },
  {
    index: 4,
    gene: "SLCO1B1",
    slug: "slco1b1",
    hgncId: "HGNC:10959",
    hgncSymbol: "SLCO1B1",
    diplotypes: new Set([
      "*1/*1",
      "*1/*5",
      "*1/*15",
      "*5/*5",
      "*5/*15",
      "*15/*15",
      "*1/*14",
      "*14/*14",
      "*1/*37",
      "*37/*37",
      "*14/*15",
      "*14/*5",
      "*5/*37",
      "*15/*37",
      "*1/*17",
    ]),
  },
  {
    index: 5,
    gene: "DPYD",
    slug: "dpyd",
    hgncId: "HGNC:3012",
    hgncSymbol: "DPYD",
    diplotypes: new Set([
      "*1/*1",
      "*1/*2A",
      "*1/*13",
      "*1/c.2846A>T",
      "*1/HapB3",
      "*2A/*2A",
      "*2A/*13",
      "*13/*13",
      "*2A/c.2846A>T",
      "*2A/HapB3",
      "HapB3/HapB3",
      "c.2846A>T/c.2846A>T",
      "c.2846A>T/HapB3",
      "*13/HapB3",
      "*1/c.1905+1G>A",
    ]),
  },
  {
    index: 6,
    gene: "TPMT",
    slug: "tpmt",
    hgncId: "HGNC:12014",
    hgncSymbol: "TPMT",
    diplotypes: new Set([
      "*1/*1",
      "*1/*2",
      "*1/*3A",
      "*1/*3B",
      "*1/*3C",
      "*3A/*3A",
      "*3A/*3C",
      "*2/*3A",
      "*3C/*3C",
      "*2/*3C",
      "*2/*2",
      "*3B/*3C",
      "*1/*4",
      "*1/*1S",
      "*3A/*4",
    ]),
  },
  {
    index: 7,
    gene: "NUDT15",
    slug: "nudt15",
    hgncId: "HGNC:23063",
    hgncSymbol: "NUDT15",
    diplotypes: new Set(["*1/*1", "*1/*2", "*1/*3", "*2/*2", "*2/*3", "*3/*3", "*1/*9"]),
  },
  {
    index: 8,
    gene: "UGT1A1",
    slug: "ugt1a1",
    hgncId: "HGNC:12530",
    hgncSymbol: "UGT1A1",
    diplotypes: new Set(["*1/*1", "*1/*28", "*1/*6", "*28/*28", "*6/*6", "*6/*28", "*1/*80"]),
  },
  {
    index: 9,
    gene: "CYP3A5",
    slug: "cyp3a5",
    hgncId: "HGNC:2638",
    hgncSymbol: "CYP3A5",
    diplotypes: new Set(["*3/*3", "*1/*1", "*1/*3", "*1/*6", "*1/*7", "*3/*6", "*3/*7"]),
  },
  {
    index: 10,
    gene: "HLA-B*57:01",
    slug: "hla-b-5701",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    diplotypes: new Set(["negative", "positive"]),
  },
  {
    index: 11,
    gene: "HLA-B*58:01",
    slug: "hla-b-5801",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    diplotypes: new Set(["negative", "positive"]),
  },
  {
    index: 12,
    gene: "HLA-B*15:02",
    slug: "hla-b-1502",
    hgncId: "HGNC:4932",
    hgncSymbol: "HLA-B",
    diplotypes: new Set(["negative", "positive"]),
  },
  {
    index: 13,
    gene: "G6PD",
    slug: "g6pd",
    hgncId: "HGNC:4057",
    hgncSymbol: "G6PD",
    diplotypes: new Set(["normal", "deficient", "variable"]),
  },
];

// Additional well-known CPIC/PharmGKB pharmacogenes recognized as PGx signals (custom gene escapes)
const EXTRA_PGX_HGNC_IDS = new Set([
  "HGNC:2615", // CYP2B6
  "HGNC:2645", // CYP4F2
  "HGNC:18365", // IFNL3
  "HGNC:7470", // MT-RNR1
  "HGNC:74", // ABCG2
  "HGNC:7646", // NAT2
  "HGNC:1397", // CACNA1S
  "HGNC:2599", // CYP2A6
]);
const EXTRA_PGX_SYMBOLS = new Set([
  "CYP2B6",
  "CYP4F2",
  "IFNL3",
  "MT-RNR1",
  "ABCG2",
  "NAT2",
  "CACNA1S",
  "CYP2A6",
  "HLA-A*31:01",
]);

const NON_HLA_BUILTIN_HGNC = new Set(
  BUILTIN_GENES.filter((g) => g.gene === g.hgncSymbol).map((g) => g.hgncId),
);
const NON_HLA_BUILTIN_SYMBOLS = new Set(
  BUILTIN_GENES.filter((g) => g.gene === g.hgncSymbol).map((g) => g.gene),
);
const HLA_PGX_LOCI = new Set(["HLA-B*57:01", "HLA-B*58:01", "HLA-B*15:02", "HLA-A*31:01"]);

const PGX_CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 128,
  stripControlChars: true,
} as const;

/** Optional projection settings for `fromBundle`. */
export interface PgxCpicFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_PGX_CPIC_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "pgx-cpic";
  readonly clinicalUnmapped: FromBundleUnmappedItem[];
  readonly sourceEntries: number;
  readonly mappedEntries: number;

  constructor(
    message: string,
    clinicalUnmapped: FromBundleUnmappedItem[],
    sourceEntries: number,
    mappedEntries: number,
  ) {
    super(message);
    this.name = "FromBundleStrictError";
    this.clinicalUnmapped = clinicalUnmapped;
    this.sourceEntries = sourceEntries;
    this.mappedEntries = mappedEntries;
  }
}

function declaresClosedPgxProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_PGX_CPIC_BUNDLE_PROFILE);
}

/** Validates an ISO YYYY-MM-DD date within `pgx-cpic` u16 day bounds (`1900-01-01..=2079-06-06`). */
function extractPgxDate(raw: unknown): string | undefined {
  const iso = extractIsoDate(raw, 1900, 2079);
  if (!iso) return undefined;
  if (iso > "2079-06-06") return undefined;
  return iso;
}

function isStrictYmd(raw: unknown): raw is string {
  return typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && extractPgxDate(raw) === raw;
}

function hasSystemCode(cc: unknown, system: string, code: string): boolean {
  return hasCoding(cc, [code], system);
}

function isGenotypeObs(res: FhirResource): boolean {
  return res.resourceType === "Observation" && hasCoding(res.code, ["84413-4"], SYS_LOINC);
}

function isPhenotypeObs(res: FhirResource): boolean {
  return res.resourceType === "Observation" && hasCoding(res.code, ["53040-2"], SYS_LOINC);
}

function isTherapeuticImplicationObs(res: FhirResource): boolean {
  return (
    res.resourceType === "Observation" &&
    hasCoding(res.code, ["therapeutic-implication"], SYS_TBD_CS)
  );
}

function findGeneStudiedComponents(res: FhirResource): FhirResource[] {
  if (!Array.isArray(res.component)) return [];
  return res.component.filter(
    (c): c is FhirResource => isRecord(c) && hasCoding(c.code, ["48018-6"], SYS_LOINC),
  );
}

/** Matches a gene-studied `CodeableConcept` against the 14 built-in CPIC pharmacogenes. */
function matchBuiltinGene(
  cc: Shc2PgxCpicCodeableConcept,
  strict: boolean,
): { spec?: BuiltinGeneSpec; error?: string } {
  const codings = cc.coding ?? [];
  if (codings.length === 0) {
    if (cc.text) {
      const hit = BUILTIN_GENES.find((g) => g.gene === cc.text || (!strict && g.gene.toUpperCase() === cc.text!.toUpperCase()));
      if (hit) return { spec: hit };
    }
    return {};
  }
  if (codings.length === 1) {
    const c0 = codings[0]!;
    if (c0.system === SYS_HGNC && c0.code) {
      for (const g of BUILTIN_GENES) {
        if (c0.code !== g.hgncId) continue;
        const dispOk = !c0.display || c0.display === g.hgncSymbol;
        if (g.gene === g.hgncSymbol) {
          if (!dispOk) {
            if (strict) return { error: `Mismatched HGNC display "${c0.display}" for ${g.gene}` };
            return { spec: g };
          }
          if (!cc.text || cc.text === g.gene) {
            return { spec: g };
          }
          if (strict) return { error: `Mismatched gene text "${cc.text}" for ${g.gene}` };
          return { spec: g };
        } else if (dispOk && cc.text === g.gene) {
          return { spec: g };
        }
      }
    }
  }
  return {};
}

function isPgxGeneCc(cc: Shc2PgxCpicCodeableConcept | undefined): boolean {
  if (!cc) return false;
  if (matchBuiltinGene(cc, false).spec) return true;
  if (cc.text) {
    const up = cc.text.trim().toUpperCase();
    if (NON_HLA_BUILTIN_SYMBOLS.has(up) || EXTRA_PGX_SYMBOLS.has(up) || HLA_PGX_LOCI.has(up)) {
      return true;
    }
  }
  for (const c of cc.coding ?? []) {
    if (c.system === SYS_HGNC && c.code) {
      if (NON_HLA_BUILTIN_HGNC.has(c.code) || EXTRA_PGX_HGNC_IDS.has(c.code)) {
        return true;
      }
    }
    if (c.display) {
      const up = c.display.trim().toUpperCase();
      if (NON_HLA_BUILTIN_SYMBOLS.has(up) || EXTRA_PGX_SYMBOLS.has(up)) {
        return true;
      }
    }
  }
  return false;
}

function extractRawDiplotypeText(
  vcc: unknown,
  strict: boolean,
): { rawText?: string; hasNonCpicCoding: boolean; codingSummary?: string } {
  if (!isRecord(vcc)) return { hasNonCpicCoding: false };
  const text = sanitizeText(vcc.text, { stripControlChars: true });
  const codings = Array.isArray(vcc.coding) ? vcc.coding.filter(isRecord) : [];
  const hasNonCpicCoding = codings.some((c) => c.system !== SYS_CPIC_DIP);
  const codingSummary = codings
    .map((c) => [c.system, c.code, c.display].filter(Boolean).join("|"))
    .filter(Boolean)
    .join("; ");

  if (text) {
    return { rawText: text, hasNonCpicCoding, codingSummary };
  }
  if (strict) {
    return { hasNonCpicCoding, codingSummary };
  }
  for (const c of codings) {
    const disp = sanitizeText(c.display, { stripControlChars: true });
    if (disp) return { rawText: disp, hasNonCpicCoding, codingSummary };
  }
  for (const c of codings) {
    const code = sanitizeText(c.code, { stripControlChars: true });
    if (code) return { rawText: code, hasNonCpicCoding, codingSummary };
  }
  return { hasNonCpicCoding, codingSummary };
}

function normalizeDiplotypeForGene(rawDip: string, geneName: string, strict: boolean): string {
  if (strict) return rawDip;
  const trimmed = rawDip.trim();
  const prefixRe = new RegExp(`^${geneName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+|(?=\\*))`, "i");
  const stripped = trimmed.replace(prefixRe, "").trim();
  return stripped || trimmed;
}

function looksLikeStarAlleleCall(text: string): boolean {
  return /\*[0-9A-Za-z+]+\s*\/\s*\*[0-9A-Za-z+]+/.test(text);
}

function ccEquals(a: Shc2PgxCpicCodeableConcept, b: Shc2PgxCpicCodeableConcept): boolean {
  if ((a.text ?? undefined) !== (b.text ?? undefined)) return false;
  const ac = a.coding ?? [];
  const bc = b.coding ?? [];
  if (ac.length !== bc.length) return false;
  for (let i = 0; i < ac.length; i++) {
    if (
      (ac[i]!.system ?? undefined) !== (bc[i]!.system ?? undefined) ||
      (ac[i]!.code ?? undefined) !== (bc[i]!.code ?? undefined) ||
      (ac[i]!.display ?? undefined) !== (bc[i]!.display ?? undefined)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Returns 0 if `bundle` does not match pharmacogenomics / CPIC genotype content,
 * or 1..100 match confidence. Explicitly rejects somatic oncology, germline-only,
 * raw-variant-only, and transplant HLA histocompatibility bundles.
 */
export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let hasIpsComp = false;
  let hasGenomicReport = false;
  let isHlaTransplantReport = false;
  let pgxGenotypes = 0;
  let pgxPhenotypes = 0;
  let pgxPanelCode = false;
  let pgxDetectedIssues = 0;
  let txImplications = 0;
  let nonPgxClinical = 0;

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition" && hasCoding(res.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "DiagnosticReport") {
      if (hasCoding(res.code, ["51969-4", "79716-7"])) hasGenomicReport = true;
      if (hasCoding(res.code, ["79716-7"])) pgxPanelCode = true;
      if (hasCoding(res.code, ["HGNC:588"])) isHlaTransplantReport = true;
    } else if (e.resourceType === "Observation") {
      if (isGenotypeObs(res)) {
        if (res.status !== "final" || !isResourceSubjectValid(res, refMap, scope)) continue;
        const geneComps = findGeneStudiedComponents(res);
        const rawDip = extractRawDiplotypeText(res.valueCodeableConcept, false).rawText ?? "";
        const hasPgxGene = geneComps.some((gc) =>
          isPgxGeneCc(extractCodeableConcept(gc.valueCodeableConcept, PGX_CC_OPTS)),
        );
        const hasCpicOrPharmVar =
          isRecord(res.valueCodeableConcept) &&
          Array.isArray(res.valueCodeableConcept.coding) &&
          res.valueCodeableConcept.coding.some(
            (c) => isRecord(c) && (c.system === SYS_CPIC_DIP || c.system === "http://www.pharmvar.org"),
          );
        const isGlString =
          isRecord(res.valueCodeableConcept) &&
          Array.isArray(res.valueCodeableConcept.coding) &&
          res.valueCodeableConcept.coding.some(
            (c) => isRecord(c) && c.system === "http://glstring.org",
          );
        if (!isGlString && (hasPgxGene || hasCpicOrPharmVar || (geneComps.length > 0 && looksLikeStarAlleleCall(rawDip)))) {
          pgxGenotypes++;
        } else {
          nonPgxClinical++;
        }
      } else if (isPhenotypeObs(res)) {
        pgxPhenotypes++;
      } else if (isTherapeuticImplicationObs(res)) {
        txImplications++;
      } else {
        nonPgxClinical++;
      }
    } else if (e.resourceType === "DetectedIssue") {
      pgxDetectedIssues++;
    } else if (e.resourceType !== "Patient" && e.resourceType !== "Organization") {
      nonPgxClinical++;
    }
  }

  // Reject transplant / histocompatibility HLA typing bundles that lack PGx-specific signals
  if (isHlaTransplantReport && pgxGenotypes === 0) return 0;

  // Must have at least 1 extractable PGx Genotype Observation (the closed Bundle profile requires >= 1 Genotype)
  if (pgxGenotypes === 0) return 0;

  if (hasIpsComp) return 15;
  if (declaresClosedPgxProfile(bundle) && nonPgxClinical === 0 && hasGenomicReport) return 100;
  if (hasGenomicReport && nonPgxClinical === 0) return 95;
  if (pgxGenotypes > 0 && (txImplications > 0 || pgxPhenotypes > 0 || pgxPanelCode || pgxDetectedIssues > 0)) {
    return nonPgxClinical <= 4 ? 88 : 75;
  }
  return nonPgxClinical === 0 ? 85 : 70;
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Audit (matches codecs/pgx-cpic/profiles/input/fsh/*)
// ---------------------------------------------------------------------------
const STRICT_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "name", "birthDate"]),
  Organization: new Set(["resourceType", "id", "meta", "name"]),
  DiagnosticReport: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "result",
    "conclusion",
  ]),
  Genotype: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "valueCodeableConcept",
    "component",
  ]),
  Phenotype: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "valueCodeableConcept",
    "interpretation",
    "derivedFrom",
    "component",
  ]),
  TherapeuticImplication: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "performer",
    "interpretation",
    "note",
    "derivedFrom",
    "component",
  ]),
};

function auditStrictClosedPgxProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 PGx-CPIC profile)`,
    });
  }

  const allowedBundleKeys = new Set(["resourceType", "id", "meta", "type", "entry"]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 PGx-CPIC profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 PGx-CPIC profile`,
        });
      }
    }
  }

  const rawEntries = Array.isArray(bundle.entry) ? bundle.entry : [];
  if (rawEntries.length < 3) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: `Bundle.entry count ${rawEntries.length} is below closed SHC2 PGx-CPIC minimum (3)`,
    });
  }

  const seenFullUrls = new Set<string>();
  for (let i = 0; i < rawEntries.length; i++) {
    const ent = rawEntries[i];
    if (!isRecord(ent)) continue;
    for (const ek of Object.keys(ent)) {
      if (ek !== "fullUrl" && ek !== "resource") {
        clinicalUnmapped.push({
          entryIndex: i,
          resourceType: "Bundle",
          path: `entry[${i}].${ek}`,
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 PGx-CPIC profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 PGx-CPIC profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 PGx-CPIC profile`,
      });
    } else {
      seenFullUrls.add(ent.fullUrl);
    }
  }

  const walkNode = (node: unknown, entryIndex: number, resourceType: string, path: string): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkNode(node[i], entryIndex, resourceType, `${path}[${i}]`);
      }
      return;
    }
    if (!isRecord(node)) return;

    if (typeof node.reference === "string" && node.reference.trim()) {
      const resolved = refMap.resolve(node);
      if (!resolved || resolved.entryIndex < 0) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: path || "reference",
          reason: `Unresolved reference "${node.reference}" in closed SHC2 PGx-CPIC profile`,
        });
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension" || k === "extension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Forbidden ${k} at ${resourceType}.${childPath} in closed SHC2 PGx-CPIC profile`,
        });
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Forbidden primitive extension at ${resourceType}.${childPath} in closed SHC2 PGx-CPIC profile`,
        });
        continue;
      }
      walkNode(v, entryIndex, resourceType, childPath);
    }
  };

  for (const e of refMap.entries) {
    const res = e.resource;
    if (Array.isArray(res.contained) && res.contained.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "contained",
        reason: "Contained resources are forbidden in closed SHC2 PGx-CPIC profile",
      });
    }

    let kindKey = e.resourceType;
    let isDerived = false;
    if (e.resourceType === "Observation") {
      if (isGenotypeObs(res)) kindKey = "Genotype";
      else if (isPhenotypeObs(res)) {
        kindKey = "Phenotype";
        isDerived = true;
      } else if (isTherapeuticImplicationObs(res)) {
        kindKey = "TherapeuticImplication";
        isDerived = true;
      }
    }

    const allowed = STRICT_ALLOWED_FIELDS[kindKey];
    if (allowed) {
      for (const k of Object.keys(res)) {
        if (!allowed.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 PGx-CPIC profile`,
          });
        }
      }
    }

    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile" && !(isDerived && mk === "tag")) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported ${e.resourceType}.meta.${mk} field in closed SHC2 PGx-CPIC profile`,
          });
        }
      }
    }

    if (e.resourceType === "Patient") {
      if (res.birthDate !== undefined && !isStrictYmd(res.birthDate)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: "Patient.birthDate must be YYYY-MM-DD (1900-01-01..=2079-06-06) in closed SHC2 PGx-CPIC profile",
        });
      }
      if (Array.isArray(res.name) && res.name.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: "Patient.name exceeds max 1 entry in closed SHC2 PGx-CPIC profile",
        });
      }
    }
    if (e.resourceType === "DiagnosticReport") {
      if (!isStrictYmd(res.effectiveDateTime)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "DiagnosticReport",
          path: "effectiveDateTime",
          reason:
            "DiagnosticReport.effectiveDateTime must be YYYY-MM-DD (1900-01-01..=2079-06-06) in closed SHC2 PGx-CPIC profile",
        });
      }
    }
    if (e.resourceType === "Observation" && (kindKey === "Genotype" || isDerived)) {
      if (!isStrictYmd(res.effectiveDateTime)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason:
            "Observation.effectiveDateTime must be YYYY-MM-DD (1900-01-01..=2079-06-06) in closed SHC2 PGx-CPIC profile",
        });
      }
    }

    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

function logUnexpectedExtensions(
  res: FhirResource,
  entryIndex: number,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (!Array.isArray(res.extension)) return;
  const rt = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  for (const ext of res.extension) {
    if (!isRecord(ext) || typeof ext.url !== "string") continue;
    if (ext.url === "http://hl7.org/fhir/StructureDefinition/narrativeLink") continue;
    const summary =
      (isRecord(ext.valueAnnotation) && typeof ext.valueAnnotation.text === "string"
        ? ext.valueAnnotation.text
        : undefined) ??
      (isRecord(ext.valueReference) && typeof ext.valueReference.reference === "string"
        ? ext.valueReference.reference
        : undefined) ??
      (typeof ext.valueString === "string" ? ext.valueString : undefined);
    clinicalUnmapped.push({
      entryIndex,
      resourceType: rt,
      path: "extension",
      reason: `Extension ${ext.url} is not carried by pgx-cpic compact model`,
      ...(summary ? { summary: truncateUtf8(summary, 140) } : {}),
    });
  }
}

// ---------------------------------------------------------------------------
// Derived (codec-derived) Phenotype & Therapeutic Implication projection
//
// These entries are data the sender provided. They are carried as given (fitted to the closed
// shc2-pgx-cpic-phenotype / -therapeutic-implication profiles); nothing is computed or checked against
// CPIC tables here. Parts the profile cannot hold are reported as unmapped; an entry that lacks a part
// the profile requires is not carried and is reported as unmapped.
// ---------------------------------------------------------------------------
const SYS_OBS_INTERP = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const SYS_RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";
const SHC2_PGX_CPIC_PHENOTYPE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-phenotype";
const SHC2_PGX_CPIC_IMPLICATION_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-therapeutic-implication";
const CODEC_PROVENANCE_SYS = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
const PHENOTYPE_VALUE_CODES = new Set<string>([
  "LA25391-6",
  "LA10317-8",
  "LA9657-3",
  "LA25390-8",
  "LA10315-2",
  "LA25393-2",
  "LA25395-7",
  "LA25394-0",
  "LA25392-4",
  "LA19542-2",
  "LA19541-4",
  "LA11884-6",
]);
const PHENOTYPE_INTERP_CODES = new Set<string>(["N", "A", "H", "NEG", "POS", "IND"]);
const SEVERITY_INTERP_CODES = new Set<string>(["AA", "A"]);
const MAX_CC_TEXT_BYTES = 512;

interface PendingDerived {
  entry: IndexedBundleEntry;
  kind: "phenotype" | "implication";
}

interface ProjectedDerivedBase {
  entryIndex: number;
  /** Bundle entry index of the carried Genotype this entry derives from. */
  genoEntryIndex: number;
  tag: Shc2PgxCpicProvenanceTag;
  effectiveDate?: string;
}

interface ProjectedPhenotype extends ProjectedDerivedBase {
  kind: "phenotype";
  value: Shc2PgxCpicPhenotypeValue;
  interpretation: Shc2PgxCpicPhenotypeInterpretation;
  geneStudied: Shc2PgxCpicCodeableConcept;
}

interface ProjectedImplication extends ProjectedDerivedBase {
  kind: "implication";
  codeText?: string;
  interpretation: Shc2PgxCpicSeverityInterpretation;
  notes: Shc2PgxCpicAnnotation[];
  components: Shc2PgxCpicTherapeuticImplicationComponent[];
}

type ProjectedDerived = ProjectedPhenotype | ProjectedImplication;

type PlainCoding = { system: string; code: string; display?: string };

function codingsOf(cc: unknown): Record<string, unknown>[] {
  return isRecord(cc) && Array.isArray(cc.coding) ? cc.coding.filter(isRecord) : [];
}

/** First coding of `cc` with `system` (and a code in `codes`, when given), as plain system/code/display. */
function pickCoding(cc: unknown, system: string, codes?: ReadonlySet<string>): PlainCoding | undefined {
  for (const c of codingsOf(cc)) {
    if (c.system !== system || typeof c.code !== "string") continue;
    if (codes && !codes.has(c.code)) continue;
    const display = sanitizeText(c.display, { maxBytes: 128, stripControlChars: true });
    return { system, code: c.code, ...(display ? { display } : {}) };
  }
  return undefined;
}

function projectDerivedObservation(
  p: PendingDerived,
  refMap: BundleRefMap,
  carriedGenotypes: ReadonlySet<number>,
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): ProjectedDerived | undefined {
  const obs = p.entry.resource;
  const entryIndex = p.entry.entryIndex;
  const label = p.kind === "phenotype" ? "Derived phenotype Observation" : "Derived therapeutic-implication Observation";
  const lost = (path: string, reason: string) =>
    clinicalUnmapped.push({ entryIndex, resourceType: "Observation", path, reason: `${label}: ${reason}` });
  const fail = (path: string, reason: string): undefined => {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path,
      reason: `${label} not carried: ${reason}`,
      summary: summarizeResource(obs),
    });
    return undefined;
  };
  const freeText = (raw: unknown, path: string, maxBytes?: number): string | undefined => {
    const t = sanitizeText(raw);
    if (t && maxBytes !== undefined && utf8ByteLength(t) > maxBytes) {
      lost(path, `text exceeds ${maxBytes} UTF-8 bytes allowed by the closed profile and was truncated`);
      return truncateUtf8(t, maxBytes).trim();
    }
    return t;
  };

  // derivedFrom: exactly 1 reference to a carried Genotype
  const df = Array.isArray(obs.derivedFrom) ? obs.derivedFrom : [];
  if (df.length !== 1) {
    return fail("derivedFrom", `closed profile requires exactly 1 derivedFrom Genotype reference (found ${df.length})`);
  }
  const target = refMap.resolve(df[0], obs);
  if (!target || target.entryIndex < 0 || !carriedGenotypes.has(target.entryIndex)) {
    return fail("derivedFrom", "derivedFrom does not reference a carried Genotype Observation");
  }

  // meta.tag: exactly one codec-provenance#codec-derived coding
  const tags = isRecord(obs.meta) && Array.isArray(obs.meta.tag) ? obs.meta.tag.filter(isRecord) : [];
  const tagRaw = tags.find((t) => t.system === CODEC_PROVENANCE_SYS && t.code === "codec-derived")!;
  const tagDisplay = sanitizeText(tagRaw.display, { maxBytes: 128, stripControlChars: true });
  const tag: Shc2PgxCpicProvenanceTag = {
    system: CODEC_PROVENANCE_SYS,
    code: "codec-derived",
    ...(tagDisplay ? { display: tagDisplay } : {}),
  };
  if (tags.length > 1) lost("meta.tag", `${tags.length - 1} additional meta.tag coding(s) not carried (closed profile allows 1)`);

  const effectiveDate = extractPgxDate(obs.effectiveDateTime) ?? extractPgxDate(obs.issued);
  const base = { entryIndex, genoEntryIndex: target.entryIndex, tag, ...(effectiveDate ? { effectiveDate } : {}) };

  // Non-strict: report top-level elements the closed profile has no place for (strict audit reports these itself)
  if (!strict) {
    const allowed = STRICT_ALLOWED_FIELDS[p.kind === "phenotype" ? "Phenotype" : "TherapeuticImplication"]!;
    for (const k of Object.keys(obs)) {
      if (allowed.has(k) || k === "text" || k === "extension" || k === "issued") continue;
      lost(k, `${k} not carried by the closed profile`);
    }
  }

  const interps = Array.isArray(obs.interpretation) ? obs.interpretation.filter(isRecord) : [];
  if (interps.length > 1) lost("interpretation", `${interps.length - 1} additional interpretation(s) not carried (closed profile allows 1)`);

  if (p.kind === "phenotype") {
    const vcc = obs.valueCodeableConcept;
    const valueCoding = pickCoding(vcc, SYS_LOINC, PHENOTYPE_VALUE_CODES);
    if (!valueCoding) {
      return fail("valueCodeableConcept", "closed profile requires a LOINC phenotype answer code (shc2-pgx-cpic-phenotype-vs)");
    }
    const valueText = isRecord(vcc) ? freeText(vcc.text, "valueCodeableConcept.text", MAX_CC_TEXT_BYTES) : undefined;
    if (!valueText) return fail("valueCodeableConcept.text", "closed profile requires valueCodeableConcept.text");
    if (codingsOf(vcc).length > 1) lost("valueCodeableConcept.coding", "additional codings not carried (closed profile allows 1)");

    const interpCoding = pickCoding(interps[0], SYS_OBS_INTERP, PHENOTYPE_INTERP_CODES);
    if (!interpCoding) {
      return fail("interpretation", "closed profile requires 1 interpretation coded from shc2-pgx-cpic-phenotype-interp-vs");
    }
    if (codingsOf(interps[0]).length > 1) lost("interpretation.coding", "additional codings not carried (closed profile allows 1)");
    if (isRecord(interps[0]) && interps[0].text !== undefined) lost("interpretation.text", "interpretation.text not carried by the closed phenotype profile");

    const geneComps = findGeneStudiedComponents(obs);
    const geneStudied = geneComps[0] ? extractCodeableConcept(geneComps[0].valueCodeableConcept, PGX_CC_OPTS) : undefined;
    if (!geneStudied) return fail("component", "closed profile requires 1 gene-studied (LOINC 48018-6) component");
    const compCount = Array.isArray(obs.component) ? obs.component.length : 0;
    if (compCount > 1) lost("component", `${compCount - 1} additional component(s) not carried (closed profile allows only gene-studied)`);

    return {
      kind: "phenotype",
      ...base,
      value: { coding: [valueCoding as Shc2PgxCpicPhenotypeValue["coding"][0]], text: valueText },
      interpretation: { coding: [interpCoding as Shc2PgxCpicPhenotypeInterpretation["coding"][0]] },
      geneStudied,
    };
  }

  // Therapeutic implication
  const codeText = isRecord(obs.code) ? freeText(obs.code.text, "code.text", MAX_CC_TEXT_BYTES) : undefined;
  if (codingsOf(obs.code).length > 1) lost("code.coding", "additional codings not carried (closed profile allows 1)");

  const sevCoding = pickCoding(interps[0], SYS_OBS_INTERP, SEVERITY_INTERP_CODES);
  const sevText = isRecord(interps[0]) ? freeText(interps[0].text, "interpretation.text", MAX_CC_TEXT_BYTES) : undefined;
  if (!sevCoding || !sevText) {
    return fail(
      "interpretation",
      "closed profile requires 1 interpretation coded from shc2-pgx-cpic-severity-interp-vs with text (severity)",
    );
  }
  if (codingsOf(interps[0]).length > 1) lost("interpretation.coding", "additional codings not carried (closed profile allows 1)");

  const rawNotes = Array.isArray(obs.note) ? obs.note.filter(isRecord) : [];
  const notes: Shc2PgxCpicAnnotation[] = [];
  for (const n of rawNotes) {
    const t = sanitizeText(n.text);
    if (!t) continue;
    if (notes.length >= 2) {
      lost("note", "note beyond the 2 allowed by the closed profile not carried");
      continue;
    }
    notes.push({ text: t });
    if (Object.keys(n).some((k) => k !== "text")) lost("note", "Annotation author/time not carried (closed profile carries note text only)");
  }
  if (notes.length === 0) return fail("note", "closed profile requires 1..2 note texts");

  const comps = Array.isArray(obs.component) ? obs.component.filter(isRecord) : [];
  const predComp = comps.find((c) => hasCoding(c.code, ["therapeutic-implication"], SYS_TBD_CS));
  const medComp = comps.find((c) => hasCoding(c.code, ["51963-7"], SYS_LOINC));
  const conclComp = comps.find((c) => hasCoding(c.code, ["conclusion-string"], SYS_TBD_CS));

  const predCoding = predComp ? codingsOf(predComp.valueCodeableConcept)[0] : undefined;
  const predCodingOut =
    predCoding && typeof predCoding.code === "string" && typeof predCoding.system === "string"
      ? pickCoding(predComp!.valueCodeableConcept, predCoding.system)
      : undefined;
  const predText =
    predComp && isRecord(predComp.valueCodeableConcept)
      ? freeText(predComp.valueCodeableConcept.text, "component[therapeutic-implication].valueCodeableConcept.text", MAX_CC_TEXT_BYTES)
      : undefined;
  if (!predCodingOut || !predText) {
    return fail("component", "closed profile requires a therapeutic-implication component with 1 coding and text");
  }
  const medCoding = medComp ? pickCoding(medComp.valueCodeableConcept, SYS_RXNORM) : undefined;
  const medText =
    medComp && isRecord(medComp.valueCodeableConcept)
      ? freeText(medComp.valueCodeableConcept.text, "component[medication-assessed].valueCodeableConcept.text", MAX_CC_TEXT_BYTES)
      : undefined;
  if (!medCoding || !medText) {
    return fail("component", "closed profile requires a medication-assessed (LOINC 51963-7) component with 1 RxNorm coding and text");
  }
  const conclText = conclComp ? sanitizeText(conclComp.valueString) : undefined;
  if (!conclText) return fail("component", "closed profile requires a conclusion-string component with valueString");

  for (const [c, name] of [
    [predComp, "therapeutic-implication"],
    [medComp, "medication-assessed"],
  ] as const) {
    if (codingsOf(c!.valueCodeableConcept).length > 1) {
      lost(`component[${name}].valueCodeableConcept.coding`, "additional codings not carried (closed profile allows 1)");
    }
  }
  const extraComps = comps.filter((c) => c !== predComp && c !== medComp && c !== conclComp);
  if (extraComps.length > 0) {
    lost(
      "component",
      `${extraComps.length} additional component(s) not carried (closed profile allows therapeutic-implication, medication-assessed, conclusion-string)`,
    );
  }

  const components: Shc2PgxCpicTherapeuticImplicationComponent[] = [
    {
      code: { coding: [{ system: SYS_TBD_CS, code: "therapeutic-implication", display: "Therapeutic Implication" }] },
      valueCodeableConcept: {
        coding: [predCodingOut as Shc2PgxCpicPredictedImplicationComponent["valueCodeableConcept"]["coding"][0]],
        text: predText,
      },
    },
    {
      code: { coding: [{ system: SYS_LOINC, code: "51963-7", display: "Medication assessed [ID]" }] },
      valueCodeableConcept: {
        coding: [medCoding as Shc2PgxCpicMedicationAssessedComponent["valueCodeableConcept"]["coding"][0]],
        text: medText,
      },
    },
    {
      code: { coding: [{ system: SYS_TBD_CS, code: "conclusion-string", display: "Conclusion Text" }] },
      valueString: conclText,
    },
  ];

  return {
    kind: "implication",
    ...base,
    ...(codeText ? { codeText } : {}),
    interpretation: {
      coding: [sevCoding as Shc2PgxCpicSeverityInterpretation["coding"][0]],
      text: sevText as Shc2PgxCpicSeverityInterpretation["text"],
    },
    notes,
    components,
  };
}

interface ExtractedGenotype {
  entryIndex: number;
  isBuiltinGene: boolean;
  builtinSpec?: BuiltinGeneSpec;
  customGeneCc?: Shc2PgxCpicCodeableConcept;
  diplotype: string;
  isBuiltinDiplotype: boolean;
  effectiveDate?: string;
}

export function fromBundle(
  bundle: unknown,
  opts?: PgxCpicFromBundleOptions,
): FromBundleResult<Shc2PgxCpicCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedPgxProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();
  const pendingDerived: PendingDerived[] = [];

  recordStructuralMeta(bundle, undefined, structuralIgnored);

  // 1. Patient (required in closed pgx-cpic Bundle; demographics optional)
  const patEntry = scope.primaryPatient;
  if (strict && !patEntry) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: "Bundle missing required Patient entry in closed SHC2 PGx-CPIC profile",
    });
  }
  let patName: Shc2PgxCpicHumanName | undefined;
  let patBirthDate: string | undefined;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "pgx-cpic", clinicalUnmapped);
    logUnexpectedExtensions(pRes, patEntry.entryIndex, clinicalUnmapped);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 128, maxGiven: 8, stripControlChars: true });
    const givenTrimmed = hn.given?.map((g) => truncateUtf8(g, 64).trim()).filter(Boolean);
    if (hn.family || (givenTrimmed && givenTrimmed.length > 0)) {
      patName = {
        ...(hn.family ? { family: hn.family } : {}),
        ...(givenTrimmed && givenTrimmed.length > 0 ? { given: givenTrimmed } : {}),
      };
    }
    if (pRes.birthDate !== undefined) {
      patBirthDate = extractPgxDate(pRes.birthDate);
      if (!patBirthDate) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: `Patient.birthDate "${String(pRes.birthDate)}" outside pgx-cpic YYYY-MM-DD range (1900-01-01..=2079-06-06)`,
        });
      }
    }
  }

  // 2. DiagnosticReport (1..1 in closed bundle)
  const reportEntries = refMap.entries.filter((e) => e.resourceType === "DiagnosticReport");
  let primaryReportEntry: IndexedBundleEntry | undefined;
  for (const re of reportEntries) {
    const subOk = checkResourceSubject(re.resource, re.entryIndex, refMap, scope, clinicalUnmapped);
    const statOk = checkExactStatus(re.resource, re.entryIndex, "status", "final", "pgx-cpic", clinicalUnmapped);
    if (!subOk || !statOk) {
      skippedEntries.add(re.entryIndex);
      continue;
    }
    if (!primaryReportEntry) {
      primaryReportEntry = re;
      mappedEntries.add(re.entryIndex);
      checkResourceNarrative(re.resource, re.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(re.resource, re.entryIndex, structuralIgnored);
      logUnexpectedExtensions(re.resource, re.entryIndex, clinicalUnmapped);
      if (re.resource.specimen !== undefined) {
        clinicalUnmapped.push({
          entryIndex: re.entryIndex,
          resourceType: "DiagnosticReport",
          path: "specimen",
          reason: "DiagnosticReport.specimen reference is not carried by pgx-cpic compact model",
        });
      }
      if (re.resource.basedOn !== undefined) {
        clinicalUnmapped.push({
          entryIndex: re.entryIndex,
          resourceType: "DiagnosticReport",
          path: "basedOn",
          reason: "DiagnosticReport.basedOn order reference is not carried by pgx-cpic compact model",
        });
      }
      if (re.resource.presentedForm !== undefined) {
        clinicalUnmapped.push({
          entryIndex: re.entryIndex,
          resourceType: "DiagnosticReport",
          path: "presentedForm",
          reason: "DiagnosticReport.presentedForm attachment is not carried inline by pgx-cpic (use shlink)",
        });
      }
      if (re.resource.conclusion !== undefined && typeof re.resource.conclusion !== "string") {
        clinicalUnmapped.push({
          entryIndex: re.entryIndex,
          resourceType: "DiagnosticReport",
          path: "conclusion",
          reason: "DiagnosticReport.conclusion is not a string; not carried",
        });
      }
    } else {
      skippedEntries.add(re.entryIndex);
      clinicalUnmapped.push({
        entryIndex: re.entryIndex,
        resourceType: "DiagnosticReport",
        reason: "Additional DiagnosticReport ignored (pgx-cpic carries a single Genomic Report)",
        summary: summarizeResource(re.resource),
      });
    }
  }
  if (strict && !primaryReportEntry) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: "Bundle missing required DiagnosticReport entry in closed SHC2 PGx-CPIC profile",
    });
  }

  // 3. Performing Laboratory Organization (0..1; prefer one referenced by DiagnosticReport.performer)
  let labName: string | undefined;
  let primaryOrgEntry: IndexedBundleEntry | undefined;
  if (primaryReportEntry && Array.isArray(primaryReportEntry.resource.performer)) {
    for (const pref of primaryReportEntry.resource.performer) {
      const target = refMap.resolve(pref, primaryReportEntry.resource);
      if (target && target.resourceType === "Organization" && target.entryIndex >= 0) {
        primaryOrgEntry = target;
        break;
      }
    }
  }
  if (!primaryOrgEntry) {
    primaryOrgEntry = refMap.entries.find((e) => e.resourceType === "Organization");
  }
  if (primaryOrgEntry) {
    const rawName = sanitizeText(primaryOrgEntry.resource.name, { stripControlChars: true });
    if (rawName) {
      if (utf8ByteLength(rawName) > 128) {
        labName = truncateUtf8(rawName, 128).trim();
        clinicalUnmapped.push({
          entryIndex: primaryOrgEntry.entryIndex,
          resourceType: "Organization",
          path: "name",
          reason: "Organization.name exceeded 128-byte limit and was truncated",
          summary: truncateUtf8(rawName, 80),
        });
      } else {
        labName = rawName;
      }
      mappedEntries.add(primaryOrgEntry.entryIndex);
      checkResourceNarrative(primaryOrgEntry.resource, primaryOrgEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(primaryOrgEntry.resource, primaryOrgEntry.entryIndex, structuralIgnored);
      logUnexpectedExtensions(primaryOrgEntry.resource, primaryOrgEntry.entryIndex, clinicalUnmapped);
    } else {
      skippedEntries.add(primaryOrgEntry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: primaryOrgEntry.entryIndex,
        resourceType: "Organization",
        path: "name",
        reason: "Organization missing name; excluded",
        summary: summarizeResource(primaryOrgEntry.resource),
      });
    }
  }

  // 4. Scan Observations: separate primary Genotypes, codec-derived Phenotypes/Implications, and upstream clinical Observations
  const builtinByIndex = new Map<number, ExtractedGenotype>();
  const customGenotypes: ExtractedGenotype[] = [];

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const obs = e.resource;

    // Codec-derived Phenotype or TherapeuticImplication -> carried (projected in step 5b once the
    // Genotypes they derive from are known)
    if (isPhenotypeObs(obs) || isTherapeuticImplicationObs(obs)) {
      if (hasCodecProvenanceTag(obs, "codec-derived")) {
        const subOk = checkResourceSubject(obs, e.entryIndex, refMap, scope, clinicalUnmapped);
        const statOk = checkExactStatus(obs, e.entryIndex, "status", "final", "pgx-cpic", clinicalUnmapped);
        if (!subOk || !statOk) {
          skippedEntries.add(e.entryIndex);
          continue;
        }
        pendingDerived.push({ entry: e, kind: isPhenotypeObs(obs) ? "phenotype" : "implication" });
        continue;
      }

      // Lab-authored (untagged) Phenotype or TherapeuticImplication: the closed profiles require the
      // codec-derived tag, and adding it would misstate where the entry came from, so it is not carried.
      skippedEntries.add(e.entryIndex);
      checkResourceNarrative(obs, e.entryIndex, clinicalUnmapped, structuralIgnored);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "meta.tag",
        reason: isPhenotypeObs(obs)
          ? "Lab-authored phenotype Observation (53040-2) without the codec-derived tag does not fit the closed pgx-cpic phenotype profile (which requires that tag); not carried"
          : "Lab-authored therapeutic-implication Observation without the codec-derived tag does not fit the closed pgx-cpic therapeutic-implication profile (which requires that tag); not carried",
        summary: summarizeResource(obs),
      });
      continue;
    }

    if (!isGenotypeObs(obs)) {
      continue; // swept into clinicalUnmapped below (e.g. 69548-6 variant, 84414-2 haplotype, diagnostic-implication)
    }

    if (hasCodecProvenanceTag(obs, "codec-derived")) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "meta.tag",
        reason: "Primary Genotype Observation cannot carry codec-derived tag",
        summary: summarizeResource(obs),
      });
      continue;
    }

    const subOk = checkResourceSubject(obs, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statOk = checkExactStatus(obs, e.entryIndex, "status", "final", "pgx-cpic", clinicalUnmapped);
    if (!subOk || !statOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const geneComps = findGeneStudiedComponents(obs);
    if (geneComps.length === 0) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: "Genotype Observation (84413-4) missing required gene-studied (LOINC 48018-6) component; excluded",
        summary: summarizeResource(obs),
      });
      continue;
    }

    const dipInfo = extractRawDiplotypeText(obs.valueCodeableConcept, strict);
    if (!dipInfo.rawText) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "valueCodeableConcept",
        reason: "Genotype Observation missing diplotype text in valueCodeableConcept; excluded",
        summary: summarizeResource(obs),
      });
      continue;
    }

    // Choose gene component (strict requires exactly 1; non-strict picks the component matching diplotype prefix if multiple)
    let chosenComp = geneComps[0]!;
    if (geneComps.length > 1) {
      if (strict) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: `Genotype Observation has ${geneComps.length} gene-studied components (closed profile allows exactly 1)`,
          summary: summarizeResource(obs),
        });
        continue;
      }
      const matchedByPrefix = geneComps.find((gc) => {
        const lbl = codeableConceptLabel(gc.valueCodeableConcept);
        return lbl ? dipInfo.rawText!.toUpperCase().startsWith(lbl.toUpperCase()) : false;
      });
      if (matchedByPrefix) chosenComp = matchedByPrefix;
      const omittedLabels = geneComps
        .filter((gc) => gc !== chosenComp)
        .map((gc) => codeableConceptLabel(gc.valueCodeableConcept))
        .filter(Boolean);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `Genotype Observation listed ${geneComps.length} gene-studied components; pgx-cpic carries 1 gene-studied per Genotype`,
        ...(omittedLabels.length > 0 ? { summary: `Omitted additional gene(s): ${omittedLabels.join(", ")}` } : {}),
      });
    }

    const geneCc = extractCodeableConcept(chosenComp.valueCodeableConcept, PGX_CC_OPTS);
    if (!geneCc) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component[48018-6]",
        reason: "Genotype Observation gene-studied component has empty valueCodeableConcept; excluded",
        summary: summarizeResource(obs),
      });
      continue;
    }

    const builtinMatch = matchBuiltinGene(geneCc, strict);
    if (builtinMatch.error) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component[48018-6]",
        reason: builtinMatch.error,
        summary: summarizeResource(obs),
      });
      continue;
    }

    // Check extra components on Genotype Observation beyond 48018-6
    if (Array.isArray(obs.component)) {
      const extraComps = obs.component.filter(
        (c) => isRecord(c) && !hasCoding(c.code, ["48018-6"], SYS_LOINC),
      );
      for (const ec of extraComps) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Additional Genotype Observation component not carried by pgx-cpic compact model",
          summary: codeableConceptLabel(ec.code) ?? summarizeResource(obs),
        });
      }
    }

    if (Array.isArray(obs.derivedFrom) && obs.derivedFrom.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "derivedFrom",
        reason: `Genotype Observation.derivedFrom (${obs.derivedFrom.length} supporting haplotype/variant ref(s)) not carried by pgx-cpic compact model`,
      });
    }
    if (obs.specimen !== undefined) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "specimen",
        reason: "Genotype Observation.specimen reference not carried by pgx-cpic compact model",
      });
    }
    if (obs.note !== undefined) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "note",
        reason: "Genotype Observation.note not carried by pgx-cpic compact model",
      });
    }
    if (obs.interpretation !== undefined) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "interpretation",
        reason: "Genotype Observation.interpretation not carried by pgx-cpic compact model",
      });
    }
    if (dipInfo.hasNonCpicCoding && !strict) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "valueCodeableConcept.coding",
        reason:
          "Non-CPIC diplotype coding (e.g. PharmVar/ClinVar) not carried by the closed pgx-cpic genotype profile; diplotype call carried as text",
        ...(dipInfo.codingSummary ? { summary: truncateUtf8(dipInfo.codingSummary, 140) } : {}),
      });
    }

    const obsEffDate = extractPgxDate(obs.effectiveDateTime) ?? extractPgxDate(obs.issued);

    if (builtinMatch.spec) {
      const spec = builtinMatch.spec;
      if (builtinByIndex.has(spec.index)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate Genotype Observation for built-in pharmacogene ${spec.gene}; excluded`,
          summary: summarizeResource(obs),
        });
        continue;
      }

      const normDip = normalizeDiplotypeForGene(dipInfo.rawText, spec.gene, strict);
      if (utf8ByteLength(normDip) > 64) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept.text",
          reason: `Diplotype call for ${spec.gene} exceeds pgx-cpic 64-byte limit`,
          summary: truncateUtf8(normDip, 80),
        });
        continue;
      }

      const isBuiltinDip = spec.diplotypes.has(normDip);
      if (
        strict &&
        !isBuiltinDip &&
        isRecord(obs.valueCodeableConcept) &&
        Array.isArray(obs.valueCodeableConcept.coding) &&
        obs.valueCodeableConcept.coding.length > 0
      ) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept.coding",
          reason: `Escape diplotype "${normDip}" for ${spec.gene} must not carry valueCodeableConcept.coding in closed profile`,
        });
        continue;
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(obs, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(obs, e.entryIndex, structuralIgnored);
      logUnexpectedExtensions(obs, e.entryIndex, clinicalUnmapped);

      builtinByIndex.set(spec.index, {
        entryIndex: e.entryIndex,
        isBuiltinGene: true,
        builtinSpec: spec,
        diplotype: normDip,
        isBuiltinDiplotype: isBuiltinDip,
        effectiveDate: obsEffDate,
      });
    } else {
      // Custom pharmacogene escape
      if (customGenotypes.length >= MAX_CUSTOM_GENES) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Custom pharmacogene exceeds pgx-cpic maximum of ${MAX_CUSTOM_GENES} custom genes`,
          summary: summarizeResource(obs),
        });
        continue;
      }
      if (customGenotypes.some((cg) => cg.customGeneCc && ccEquals(cg.customGeneCc, geneCc))) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Duplicate custom pharmacogene Genotype Observation; excluded",
          summary: summarizeResource(obs),
        });
        continue;
      }

      const rawDip = dipInfo.rawText.trim();
      if (utf8ByteLength(rawDip) > 64) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept.text",
          reason: "Custom gene diplotype call exceeds pgx-cpic 64-byte limit",
          summary: truncateUtf8(rawDip, 80),
        });
        continue;
      }
      if (
        strict &&
        isRecord(obs.valueCodeableConcept) &&
        Array.isArray(obs.valueCodeableConcept.coding) &&
        obs.valueCodeableConcept.coding.length > 0
      ) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept.coding",
          reason: "Custom gene diplotype must not carry valueCodeableConcept.coding in closed profile",
        });
        continue;
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(obs, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(obs, e.entryIndex, structuralIgnored);
      logUnexpectedExtensions(obs, e.entryIndex, clinicalUnmapped);

      customGenotypes.push({
        entryIndex: e.entryIndex,
        isBuiltinGene: false,
        customGeneCc: geneCc,
        diplotype: rawDip,
        isBuiltinDiplotype: false,
        effectiveDate: obsEffDate,
      });
    }
  }

  // Canonical order: built-in genes 0..13 followed by custom genes in input order
  const orderedGenotypes: ExtractedGenotype[] = [
    ...[...builtinByIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, g]) => g),
    ...customGenotypes,
  ];

  // 5. Determine single report testDate (YYYY-MM-DD in 1900-01-01..=2079-06-06)
  const repEffDate = primaryReportEntry ? extractPgxDate(primaryReportEntry.resource.effectiveDateTime) : undefined;
  const repIssuedDate = primaryReportEntry ? extractPgxDate(primaryReportEntry.resource.issued) : undefined;
  const firstGenoDate = orderedGenotypes.map((g) => g.effectiveDate).find(Boolean);
  const testDate = repEffDate ?? repIssuedDate ?? firstGenoDate;

  if (primaryReportEntry && !repEffDate && primaryReportEntry.resource.effectiveDateTime !== undefined) {
    clinicalUnmapped.push({
      entryIndex: primaryReportEntry.entryIndex,
      resourceType: "DiagnosticReport",
      path: "effectiveDateTime",
      reason: `DiagnosticReport.effectiveDateTime "${String(primaryReportEntry.resource.effectiveDateTime)}" is not a full YYYY-MM-DD date; fell back to ${testDate ?? "none"}`,
    });
  }
  if (testDate) {
    for (const g of orderedGenotypes) {
      if (g.effectiveDate && g.effectiveDate !== testDate) {
        clinicalUnmapped.push({
          entryIndex: g.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `Genotype Observation date (${g.effectiveDate}) differs from report testDate (${testDate}); normalized to report testDate`,
        });
      }
    }
  }

  // 5b. Carry codec-derived Phenotypes / Therapeutic Implications that fit the closed profiles
  const carriedGenotypes = new Set(orderedGenotypes.map((g) => g.entryIndex));
  const projectedDerived: ProjectedDerived[] = [];
  for (const p of pendingDerived) {
    const proj = projectDerivedObservation(p, refMap, carriedGenotypes, strict, clinicalUnmapped);
    if (!proj) {
      skippedEntries.add(p.entry.entryIndex);
      checkResourceNarrative(p.entry.resource, p.entry.entryIndex, clinicalUnmapped, structuralIgnored);
      continue;
    }
    mappedEntries.add(p.entry.entryIndex);
    checkResourceNarrative(p.entry.resource, p.entry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(p.entry.resource, p.entry.entryIndex, structuralIgnored);
    logUnexpectedExtensions(p.entry.resource, p.entry.entryIndex, clinicalUnmapped);
    if (testDate && proj.effectiveDate && proj.effectiveDate !== testDate) {
      clinicalUnmapped.push({
        entryIndex: p.entry.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Derived Observation date (${proj.effectiveDate}) differs from report testDate (${testDate}); normalized to report testDate`,
      });
    }
    projectedDerived.push(proj);
  }

  // 6. Sweep remaining unmapped entries honestly into clinicalUnmapped[]
  const ignoredEntryIndices = new Set(
    structuralIgnored.filter((i) => i.entryIndex !== undefined && !i.path).map((i) => i.entryIndex!),
  );
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );

  for (const e of refMap.entries) {
    if (
      mappedEntries.has(e.entryIndex) ||
      skippedEntries.has(e.entryIndex) ||
      ignoredEntryIndices.has(e.entryIndex) ||
      reportedUnmappedIndices.has(e.entryIndex)
    ) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    let reason = `Resource type ${e.resourceType} is not supported by pgx-cpic compact model`;
    if (e.resourceType === "Observation") {
      if (hasCoding(e.resource.code, ["69548-6"], SYS_LOINC)) {
        reason = "Genetic variant assessment (LOINC 69548-6) is not carried by pgx-cpic diplotype panel";
      } else if (hasCoding(e.resource.code, ["84414-2"], SYS_LOINC)) {
        reason = "Haplotype Observation (LOINC 84414-2) is not carried separately by pgx-cpic diplotype panel";
      } else if (hasCoding(e.resource.code, ["diagnostic-implication"], SYS_TBD_CS)) {
        reason = "Diagnostic implication Observation is not carried by pgx-cpic pharmacogenomics model";
      } else if (hasCoding(e.resource.code, ["82120-7"], SYS_LOINC)) {
        reason = "Sequence phase relationship Observation (LOINC 82120-7) is not carried by pgx-cpic";
      } else {
        reason = `Observation (${codeableConceptLabel(e.resource.code) ?? "unrecognized code"}) is not supported by pgx-cpic compact model`;
      }
    } else if (e.resourceType === "Task") {
      reason = "Medication recommendation / follow-up Task is not carried by the closed pgx-cpic profile";
    } else if (e.resourceType === "DetectedIssue") {
      reason = "DetectedIssue alert is not carried by the closed pgx-cpic profile (drug-gene guidance travels as codec-derived therapeutic-implication Observations)";
    } else if (e.resourceType === "Specimen" || e.resourceType === "ServiceRequest" || e.resourceType === "MolecularSequence" || e.resourceType === "Procedure") {
      reason = `Genomic workflow/raw-sequence ${e.resourceType} resource is not carried by pgx-cpic compact model`;
    }
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason,
      summary: summarizeResource(e.resource),
    });
  }

  // 7. Strict closed-profile audit
  if (strict) {
    auditStrictClosedPgxProfile(bundle, refMap, clinicalUnmapped);
    if (
      clinicalUnmapped.length > 0 ||
      skippedEntries.size > 0 ||
      mappedEntries.size < sourceEntries
    ) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      const count = clinicalUnmapped.length;
      const reason =
        preview ||
        `${sourceEntries - mappedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
      throw new FromBundleStrictError(
        `Strict SHC2 PGx-CPIC projection refused (${count} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  if (orderedGenotypes.length === 0) {
    throw new Error("Bundle contains no valid finalized pharmacogene Genotype Observations (LOINC 84413-4) for pgx-cpic");
  }
  if (!testDate) {
    throw new Error("Bundle lacks a valid YYYY-MM-DD test date (1900-01-01..=2079-06-06) for pgx-cpic");
  }

  // 8. Build canonical closed Shc2PgxCpicBundle: Patient, Organization, DiagnosticReport, each Genotype followed by
  //    its carried Phenotype(s), then carried Therapeutic Implications (grouped by Genotype order).
  const entries: Shc2PgxCpicBundleEntry[] = [];
  let nextIdx = 0;

  // Patient at resource:0
  const patRes: Shc2PgxCpicPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_PGX_CPIC_PATIENT_PROFILE] },
    ...(patName ? { name: [patName] } : {}),
    ...(patBirthDate ? { birthDate: patBirthDate } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patRes });

  // Optional Organization at resource:1
  let orgRef: string | undefined;
  if (labName) {
    const orgRes: Shc2PgxCpicOrganization = {
      resourceType: "Organization",
      id: "1",
      meta: { profile: [SHC2_PGX_CPIC_ORG_PROFILE] },
      name: labName,
    };
    orgRef = `resource:${nextIdx++}`;
    entries.push({ fullUrl: orgRef, resource: orgRes });
  }

  const reportRef = `resource:${nextIdx++}`;
  const resultRefs: string[] = [];
  const obsEntriesToPush: Shc2PgxCpicBundleEntry[] = [];
  const genoOutByEntryIndex = new Map<number, { ref: string; id: string; order: number }>();
  const perfOut = orgRef ? { performer: [{ reference: orgRef }] as [{ reference: string }] } : {};
  const usedIds = new Set<string>();
  const uniqueId = (base: string): string => {
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };
  const pushObs = (resource: Shc2PgxCpicBundleEntry["resource"]): string => {
    const ref = `resource:${nextIdx++}`;
    resultRefs.push(ref);
    obsEntriesToPush.push({ fullUrl: ref, resource });
    return ref;
  };
  const derivedCategory: Shc2PgxCpicPhenotype["category"] = [
    { coding: [{ system: SYS_OBS_CAT, code: "laboratory", display: "Laboratory" }] },
    { coding: [{ system: SYS_V2_0074, code: "GE", display: "Genetics" }] },
  ];

  let customCounter = 0;
  for (const g of orderedGenotypes) {

    let genoId: string;
    let geneStudiedVcc: Shc2PgxCpicCodeableConcept;
    let valVcc: Shc2PgxCpicGenotype["valueCodeableConcept"];

    if (g.isBuiltinGene && g.builtinSpec) {
      const spec = g.builtinSpec;
      genoId = `geno-${spec.slug}`;
      geneStudiedVcc = {
        coding: [{ system: SYS_HGNC, code: spec.hgncId, display: spec.hgncSymbol }],
        text: spec.gene,
      };
      if (g.isBuiltinDiplotype) {
        const dipCode = `${spec.gene} ${g.diplotype}`;
        valVcc = {
          coding: [{ system: SYS_CPIC_DIP, code: dipCode, display: dipCode }],
          text: g.diplotype,
        };
      } else {
        valVcc = { text: g.diplotype };
      }
    } else {
      customCounter++;
      genoId = `geno-custom-${customCounter}`;
      geneStudiedVcc = g.customGeneCc!;
      valVcc = { text: g.diplotype };
    }

    const genoRes: Shc2PgxCpicGenotype = {
      resourceType: "Observation",
      id: genoId,
      meta: { profile: [SHC2_PGX_CPIC_GENOTYPE_PROFILE] },
      status: "final",
      category: [
        { coding: [{ system: SYS_OBS_CAT, code: "laboratory", display: "Laboratory" }] },
        { coding: [{ system: SYS_V2_0074, code: "GE", display: "Genetics" }] },
      ],
      code: { coding: [{ system: SYS_LOINC, code: "84413-4", display: "Genotype display name" }] },
      subject: { reference: "resource:0" },
      effectiveDateTime: testDate,
      ...(orgRef ? { performer: [{ reference: orgRef }] } : {}),
      valueCodeableConcept: valVcc,
      component: [
        {
          code: { coding: [{ system: SYS_LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
          valueCodeableConcept: geneStudiedVcc,
        },
      ],
    };

    usedIds.add(genoId);
    const gRef = pushObs(genoRes);
    genoOutByEntryIndex.set(g.entryIndex, { ref: gRef, id: genoId, order: genoOutByEntryIndex.size });

    for (const ph of projectedDerived) {
      if (ph.kind !== "phenotype" || ph.genoEntryIndex !== g.entryIndex) continue;
      const phRes: Shc2PgxCpicPhenotype = {
        resourceType: "Observation",
        id: uniqueId(genoId.replace(/^geno-/, "pheno-")),
        meta: { profile: [SHC2_PGX_CPIC_PHENOTYPE_PROFILE], tag: [ph.tag] },
        status: "final",
        category: derivedCategory,
        code: {
          coding: [{ system: SYS_LOINC, code: "53040-2", display: "Genetic variation's effect on drug metabolism" }],
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: testDate,
        ...perfOut,
        valueCodeableConcept: ph.value,
        interpretation: [ph.interpretation],
        derivedFrom: [{ reference: gRef }],
        component: [
          {
            code: { coding: [{ system: SYS_LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
            valueCodeableConcept: ph.geneStudied,
          },
        ],
      };
      pushObs(phRes);
    }
  }

  const implications = projectedDerived
    .filter((d): d is ProjectedImplication => d.kind === "implication")
    .map((d, inputOrder) => ({ d, inputOrder, genoOrder: genoOutByEntryIndex.get(d.genoEntryIndex)!.order }))
    .sort((a, b) => a.genoOrder - b.genoOrder || a.inputOrder - b.inputOrder);
  let implCounter = 0;
  for (const { d } of implications) {
    const imRes: Shc2PgxCpicTherapeuticImplication = {
      resourceType: "Observation",
      id: uniqueId(`implication-${++implCounter}`),
      meta: { profile: [SHC2_PGX_CPIC_IMPLICATION_PROFILE], tag: [d.tag] },
      status: "final",
      category: derivedCategory,
      code: {
        coding: [{ system: SYS_TBD_CS, code: "therapeutic-implication", display: "Therapeutic Implication" }],
        ...(d.codeText ? { text: d.codeText } : {}),
      },
      subject: { reference: "resource:0" },
      effectiveDateTime: testDate,
      ...perfOut,
      interpretation: [d.interpretation],
      note: d.notes,
      derivedFrom: [{ reference: genoOutByEntryIndex.get(d.genoEntryIndex)!.ref }],
      component: d.components,
    };
    pushObs(imRes);
  }

  const conclusion =
    primaryReportEntry && typeof primaryReportEntry.resource.conclusion === "string"
      ? sanitizeText(primaryReportEntry.resource.conclusion)
      : undefined;

  const reportRes: Shc2PgxCpicGenomicReport = {
    resourceType: "DiagnosticReport",
    id: "pgx-report",
    meta: { profile: [SHC2_PGX_CPIC_REPORT_PROFILE] },
    status: "final",
    category: [{ coding: [{ system: SYS_V2_0074, code: "GE", display: "Genetics" }] }],
    code: {
      coding: [{ system: SYS_LOINC, code: "51969-4", display: "Genetic analysis report" }],
      text: "CPIC Pharmacogenomics Diplotype Panel",
    },
    subject: { reference: "resource:0" },
    effectiveDateTime: testDate,
    ...(orgRef ? { performer: [{ reference: orgRef }] } : {}),
    result: resultRefs.map((reference) => ({ reference })),
    ...(conclusion ? { conclusion } : {}),
  };
  entries.push({ fullUrl: reportRef, resource: reportRes });
  entries.push(...obsEntriesToPush);

  const closedBundle: Shc2PgxCpicBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_PGX_CPIC_BUNDLE_PROFILE] },
    type: "collection",
    entry: entries,
  };

  return {
    codecName: "pgx-cpic",
    igLabel: "HL7 FHIR R4 Pharmacogenomics Panel (Genomics Reporting 3.0.0 / CPIC)",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const PGX_CPIC_FROM_BUNDLE: FromBundleProcessor<Shc2PgxCpicCardContents> = {
  codecName: "pgx-cpic",
  igLabel: "HL7 FHIR R4 Pharmacogenomics Panel (Genomics Reporting 3.0.0 / CPIC)",
  canProject,
  fromBundle,
};
