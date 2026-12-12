// Sender-side HL7 FHIR R4 Dental Chart Bundle -> closed `Shc2DentalChartCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  CODEC_PROVENANCE_SYSTEM,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  truncateUtf8,
  utf8ByteLength,
  validateQuantity,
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
  Shc2DentalChartBundle,
  Shc2DentalChartBundleEntry,
  Shc2DentalChartCardContents,
  Shc2DentalChartCodeableConcept,
  Shc2DentalChartObsComponent,
  Shc2DentalChartObservation,
  Shc2DentalChartPatient,
  Shc2DentalChartPractitioner,
  Shc2DentalChartSurfaceCC,
  Shc2DentalChartToothBodySite,
} from "./types.ts";

/** Canonical URL of the closed SHC2 Dental Chart Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_DENTAL_CHART_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle";

const PROF_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-patient";
const PROF_PRACTITIONER = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-practitioner";
const PROF_PERIO_SUMMARY = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary";
const PROF_TOOTH_STATUS = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status";
const PROF_PERIO = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio";
const PROF_CARIES = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries";
const PROF_RESTORATION = "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration";

const SYS_DENTAL = "https://lab.smarthealth.cards/CodeSystem/dental-chart";
const SYS_SNOMED = "http://snomed.info/sct";
const SYS_EX_TOOTH = "http://terminology.hl7.org/CodeSystem/ex-tooth";
const SYS_ADA_UNIV = "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem";
const SYS_UCUM = "http://unitsofmeasure.org";
const SYS_OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const SYS_ICD10CM = "http://hl7.org/fhir/sid/icd-10-cm";
const SYS_CDT = "http://www.ada.org/cdt";
const SYS_SNODENT = "http://www.ada.org/snodent";

const MAX_RESTORATIONS_PER_TOOTH = 6;
const SITES = ["MB", "B", "DB", "ML", "L", "DL"] as const;
type SiteCode = (typeof SITES)[number];

const SITE_DISPLAY: Record<SiteCode, string> = {
  MB: "Mesio-buccal (MB)",
  B: "Mid-buccal (B)",
  DB: "Disto-buccal (DB)",
  ML: "Mesio-lingual (ML)",
  L: "Mid-lingual (L)",
  DL: "Disto-lingual (DL)",
};

const SURFACE_ORDER = ["M", "O", "D", "B", "L", "I", "F", "R"] as const;
const SURFACE_DISPLAY: Record<string, string> = {
  M: "Mesial",
  O: "Occlusal",
  D: "Distal",
  B: "Buccal",
  L: "Lingual",
  I: "Incisal",
  F: "Facial",
  R: "Root",
};

interface ToothMeta {
  universal: number; // 1..32
  fdi: number; // 11..48
  sctid: string;
  arch: "maxillary" | "mandibular";
  side: "right" | "left";
  kind: string;
}

const TEETH: readonly ToothMeta[] = [
  { universal: 1, fdi: 18, sctid: "68085002", arch: "maxillary", side: "right", kind: "third molar" },
  { universal: 2, fdi: 17, sctid: "863902006", arch: "maxillary", side: "right", kind: "second molar" },
  { universal: 3, fdi: 16, sctid: "865995000", arch: "maxillary", side: "right", kind: "first molar" },
  { universal: 4, fdi: 15, sctid: "36492000", arch: "maxillary", side: "right", kind: "second premolar" },
  { universal: 5, fdi: 14, sctid: "57826002", arch: "maxillary", side: "right", kind: "first premolar" },
  { universal: 6, fdi: 13, sctid: "860767006", arch: "maxillary", side: "right", kind: "canine" },
  { universal: 7, fdi: 12, sctid: "424877001", arch: "maxillary", side: "right", kind: "lateral incisor" },
  { universal: 8, fdi: 11, sctid: "422653006", arch: "maxillary", side: "right", kind: "central incisor" },
  { universal: 9, fdi: 21, sctid: "424399000", arch: "maxillary", side: "left", kind: "central incisor" },
  { universal: 10, fdi: 22, sctid: "423185002", arch: "maxillary", side: "left", kind: "lateral incisor" },
  { universal: 11, fdi: 23, sctid: "860780009", arch: "maxillary", side: "left", kind: "canine" },
  { universal: 12, fdi: 24, sctid: "61897005", arch: "maxillary", side: "left", kind: "first premolar" },
  { universal: 13, fdi: 25, sctid: "23226009", arch: "maxillary", side: "left", kind: "second premolar" },
  { universal: 14, fdi: 26, sctid: "865988009", arch: "maxillary", side: "left", kind: "first molar" },
  { universal: 15, fdi: 27, sctid: "863901004", arch: "maxillary", side: "left", kind: "second molar" },
  { universal: 16, fdi: 28, sctid: "87704003", arch: "maxillary", side: "left", kind: "third molar" },
  { universal: 17, fdi: 38, sctid: "74344005", arch: "mandibular", side: "left", kind: "third molar" },
  { universal: 18, fdi: 37, sctid: "863898000", arch: "mandibular", side: "left", kind: "second molar" },
  { universal: 19, fdi: 36, sctid: "866006002", arch: "mandibular", side: "left", kind: "first molar" },
  { universal: 20, fdi: 35, sctid: "24573005", arch: "mandibular", side: "left", kind: "second premolar" },
  { universal: 21, fdi: 34, sctid: "2400006", arch: "mandibular", side: "left", kind: "first premolar" },
  { universal: 22, fdi: 33, sctid: "860782001", arch: "mandibular", side: "left", kind: "canine" },
  { universal: 23, fdi: 32, sctid: "423331005", arch: "mandibular", side: "left", kind: "lateral incisor" },
  { universal: 24, fdi: 31, sctid: "425106001", arch: "mandibular", side: "left", kind: "central incisor" },
  { universal: 25, fdi: 41, sctid: "424575004", arch: "mandibular", side: "right", kind: "central incisor" },
  { universal: 26, fdi: 42, sctid: "423937004", arch: "mandibular", side: "right", kind: "lateral incisor" },
  { universal: 27, fdi: 43, sctid: "860785004", arch: "mandibular", side: "right", kind: "canine" },
  { universal: 28, fdi: 44, sctid: "80140008", arch: "mandibular", side: "right", kind: "first premolar" },
  { universal: 29, fdi: 45, sctid: "8873007", arch: "mandibular", side: "right", kind: "second premolar" },
  { universal: 30, fdi: 46, sctid: "866005003", arch: "mandibular", side: "right", kind: "first molar" },
  { universal: 31, fdi: 47, sctid: "863899008", arch: "mandibular", side: "right", kind: "second molar" },
  { universal: 32, fdi: 48, sctid: "38994002", arch: "mandibular", side: "right", kind: "third molar" },
];

const SCTID_TO_TOOTH_IDX = new Map<string, number>(TEETH.map((t, i) => [t.sctid, i]));
const FDI_TO_TOOTH_IDX = new Map<number, number>(TEETH.map((t, i) => [t.fdi, i]));

// Legacy/alternate SNOMED CT & SNODENT permanent tooth codes encountered in HL7 US Dental Data Exchange IGs
const LEGACY_SNOMED_TO_TOOTH_IDX: Readonly<Record<string, number>> = {
  "245574002": 6, // Maxillary right lateral incisor (Universal #7)
  "48402004": 17, // Mandibular left second molar (Universal #18)
  "245569009": 7, // Maxillary right central incisor (#8)
  "245570005": 8, // Maxillary left central incisor (#9)
  "245575001": 9, // Maxillary left lateral incisor (#10)
  "245578004": 5, // Maxillary right canine (#6)
  "245579007": 10, // Maxillary left canine (#11)
  "245650000": 2, // Maxillary right first molar (#3)
  "245651001": 13, // Maxillary left first molar (#14)
  "245653003": 1, // Maxillary right second molar (#2)
  "245654009": 14, // Maxillary left second molar (#15)
  "245658007": 29, // Mandibular right first molar (#30)
  "245659004": 18, // Mandibular left first molar (#19)
  "245661008": 30, // Mandibular right second molar (#31)
};

const LEGACY_SNODENT_TO_TOOTH_IDX: Readonly<Record<string, number>> = {
  "161372D": 17, // Permanent lower left second molar (#18)
  "161941D": 6, // Permanent upper right lateral incisor (#7)
};

const CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

const SURFACE_CC_OPTS = {
  maxCodings: 12,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

/** Optional projection settings for `fromBundle`. */
export interface DentalFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_DENTAL_CHART_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "dental-chart";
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

function declaresClosedDentalProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_DENTAL_CHART_BUNDLE_PROFILE);
}

function adaUniversalDisplay(tm: (typeof TEETH)[number]): string {
  if (tm.universal === 19) return "Permanent mandibular left second molar tooth";
  if (tm.universal === 21) return "Permanent mandibular lower left first premolar tooth";
  return `Permanent ${tm.arch} ${tm.side} ${tm.kind} tooth`;
}

function makeCanonicalToothBodySite(toothIdx: number): Shc2DentalChartToothBodySite {
  const tm = TEETH[toothIdx]!;
  return {
    coding: [
      {
        system: SYS_SNOMED,
        code: tm.sctid,
        display: `Structure of permanent ${tm.arch} ${tm.side} ${tm.kind} tooth`,
      },
      {
        system: SYS_EX_TOOTH,
        code: String(tm.fdi),
        display: String(tm.fdi),
      },
      {
        system: SYS_ADA_UNIV,
        code: String(tm.universal),
        display: adaUniversalDisplay(tm),
      },
    ],
    text: `Tooth #${tm.universal} (FDI ${tm.fdi})`,
  };
}

/**
 * Resolves a permanent tooth index (`0..31` for Universal `#1..#32`) from a `CodeableConcept` (or array of them).
 * In `strict` mode, requires ONLY the 3 official systems (`SNOMED`, `ex-tooth`, `ADAUniversal`) and all supplied codings to agree.
 */
function resolveToothIndex(
  rawBodySite: unknown,
  strict: boolean,
): { toothIdx?: number; error?: string } {
  const siteList = Array.isArray(rawBodySite) ? rawBodySite : [rawBodySite];
  let resolved: number | undefined;

  for (const bs of siteList) {
    if (!isRecord(bs)) continue;
    if (Array.isArray(bs.coding)) {
      if (strict && (bs.coding.length === 0 || bs.coding.length > 3)) {
        return { error: "Observation.bodySite requires 1..3 standard tooth codings" };
      }
      for (const c of bs.coding) {
        if (!isRecord(c) || typeof c.code !== "string") continue;
        const sys = typeof c.system === "string" ? c.system : "";
        const code = c.code.trim();
        let idx: number | undefined;

        if (sys === SYS_SNOMED) {
          idx = SCTID_TO_TOOTH_IDX.get(code);
          if (idx === undefined && !strict) {
            idx = LEGACY_SNOMED_TO_TOOTH_IDX[code];
          }
          if (idx === undefined && strict) {
            return { error: `Unknown permanent tooth SNOMED CT code "${code}"` };
          }
        } else if (sys === SYS_EX_TOOTH) {
          const n = Number(code);
          if (Number.isInteger(n)) idx = FDI_TO_TOOTH_IDX.get(n);
          if (idx === undefined && strict) {
            return { error: `Unknown permanent tooth ex-tooth FDI code "${code}"` };
          }
        } else if (sys === SYS_ADA_UNIV) {
          const n = Number(code);
          if (Number.isInteger(n) && n >= 1 && n <= 32) {
            idx = n - 1;
            if (strict && typeof c.display === "string" && c.display !== adaUniversalDisplay(TEETH[idx]!)) {
              return { error: `Non-canonical ADA Universal tooth display "${c.display}"` };
            }
          } else if (strict) return { error: `Invalid ADA Universal tooth code "${code}"` };
        } else if (!strict && sys === SYS_SNODENT) {
          idx = LEGACY_SNODENT_TO_TOOTH_IDX[code];
        } else if (strict) {
          return { error: `Unsupported bodySite.coding.system "${sys}"` };
        }

        if (idx !== undefined) {
          if (resolved !== undefined && resolved !== idx) {
            return { error: "Conflicting tooth codings in bodySite" };
          }
          resolved = idx;
        }
      }
    }

    // Non-strict text fallback (e.g. "Tooth #4" or "Mandibular left second molar tooth")
    if (resolved === undefined && !strict && typeof bs.text === "string") {
      const m = bs.text.match(/\btooth\s*#?\s*(\d{1,2})\b/i);
      if (m) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 32) resolved = n - 1;
      }
    }
  }

  if (resolved === undefined) {
    return { error: "Unable to resolve permanent adult tooth (1..32) from bodySite" };
  }
  return { toothIdx: resolved };
}

function classifyBuiltinToothStatus(cc: Shc2DentalChartCodeableConcept): string | undefined {
  if (cc.coding?.length === 1 && cc.coding[0]?.system === SYS_DENTAL) {
    const code = cc.coding[0].code;
    if (
      code === "present" ||
      code === "missing" ||
      code === "implant" ||
      code === "unerupted" ||
      code === "root-tip"
    ) {
      return code;
    }
  }
  return undefined;
}

function extractSurfacesFromText(text: string): string[] {
  // Recognizes explicit parenthetical/token surface codes like "(MOB)" or "Mesial-occlusal-buccal"
  const found = new Set<string>();
  const parenMatch = text.match(/\(([MODBLIFR]{1,5})\)/);
  if (parenMatch) {
    for (const ch of parenMatch[1]!) found.add(ch);
  }
  const lower = text.toLowerCase();
  if (/\bmesial\b/.test(lower)) found.add("M");
  if (/\bocclusal\b/.test(lower)) found.add("O");
  if (/\bdistal\b/.test(lower)) found.add("D");
  if (/\bbuccal\b/.test(lower)) found.add("B");
  if (/\blingual\b|\bpalatal\b/.test(lower)) found.add("L");
  if (/\bincisal\b/.test(lower)) found.add("I");
  if (/\bfacial\b|\blabial\b/.test(lower)) found.add("F");
  return SURFACE_ORDER.filter((s) => found.has(s));
}

function makeSurfacesCc(letters: readonly string[]): Shc2DentalChartSurfaceCC {
  const ordered = SURFACE_ORDER.filter((s) => letters.includes(s));
  return {
    coding: ordered.map((s) => ({
      system: SYS_DENTAL,
      code: `surface-${s}`,
      display: SURFACE_DISPLAY[s]!,
    })),
    text: ordered.join(","),
  };
}

function mapCdtToRestorationCode(cdtCode: string): Shc2DentalChartCodeableConcept | undefined {
  const c = cdtCode.toUpperCase().trim();
  if (/^D21(40|50|60|61)$/.test(c)) {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-amalgam", display: "Amalgam restoration" }],
      text: "Amalgam restoration",
    };
  }
  if (/^D23(3[0125]|9[0-4])$/.test(c)) {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-composite", display: "Composite restoration" }],
      text: "Composite restoration",
    };
  }
  if (/^D27\d\d$/.test(c)) {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-crown", display: "Dental crown" }],
      text: "Dental crown",
    };
  }
  if (/^D296[012]$/.test(c)) {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-veneer", display: "Dental veneer" }],
      text: "Dental veneer",
    };
  }
  if (/^D62\d\d$/.test(c)) {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-pontic", display: "Bridge pontic" }],
      text: "Bridge pontic",
    };
  }
  if (/^D33(10|20|30)$/.test(c)) {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-root-canal", display: "Root canal therapy" }],
      text: "Root canal therapy",
    };
  }
  if (c === "D1351") {
    return {
      coding: [{ system: SYS_DENTAL, code: "restoration-sealant", display: "Dental sealant" }],
      text: "Dental sealant",
    };
  }
  return undefined;
}

function isRestorativeCdt(cdtCode: string): boolean {
  const c = cdtCode.toUpperCase().trim();
  // D2000-D2999 restorative, D3310-D3330 endodontic RCT, D6200-D6299 pontics, D1351 sealant
  return (
    /^D2[1-9]\d\d$/.test(c) ||
    /^D33[123]0$/.test(c) ||
    /^D62\d\d$/.test(c) ||
    c === "D1351"
  );
}

function isDentalCariesCondition(res: FhirResource): boolean {
  if (res.resourceType !== "Condition") return false;
  if (hasCoding(res.code, ["80967001"], SYS_SNOMED)) return true;
  if (isRecord(res.code) && Array.isArray(res.code.coding)) {
    for (const c of res.code.coding) {
      if (isRecord(c) && c.system === SYS_ICD10CM && typeof c.code === "string" && c.code.startsWith("K02")) {
        return true;
      }
    }
  }
  return false;
}

function isDentalChartObservation(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (
    hasCoding(res.code, ["perio-summary", "tooth-status"], SYS_DENTAL) ||
    hasCoding(res.code, ["286546002", "80967001"], SYS_SNOMED)
  ) {
    return true;
  }
  if (
    isRecord(res.code) &&
    Array.isArray(res.code.coding) &&
    res.code.coding.some(
      (c) => isRecord(c) && c.system === SYS_DENTAL && typeof c.code === "string" && c.code.startsWith("restoration-"),
    )
  ) {
    return true;
  }
  // Custom restoration observation or tooth-level exam observation with resolvable permanent tooth bodySite
  if (res.bodySite !== undefined && resolveToothIndex(res.bodySite, false).toothIdx !== undefined) {
    return true;
  }
  return false;
}

export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let closedDentalObs = 0;
  let toothScopedFindings = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition" && hasCoding(res.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (isDentalChartObservation(res)) {
        if (
          hasCoding(res.code, ["perio-summary", "tooth-status"], SYS_DENTAL) ||
          hasCoding(res.code, ["286546002", "80967001"], SYS_SNOMED) ||
          (isRecord(res.code) &&
            Array.isArray(res.code.coding) &&
            res.code.coding.some((c) => isRecord(c) && c.system === SYS_DENTAL))
        ) {
          closedDentalObs++;
        } else {
          toothScopedFindings++;
        }
      } else {
        otherClinical++;
      }
    } else if (e.resourceType === "Condition") {
      if (isDentalCariesCondition(res) && resolveToothIndex(res.bodySite, false).toothIdx !== undefined) {
        toothScopedFindings++;
      } else {
        otherClinical++;
      }
    } else if (e.resourceType === "Procedure") {
      const cdt =
        isRecord(res.code) && Array.isArray(res.code.coding)
          ? res.code.coding.find((c) => isRecord(c) && c.system === SYS_CDT && typeof c.code === "string")?.code
          : undefined;
      if (
        typeof cdt === "string" &&
        isRestorativeCdt(cdt) &&
        resolveToothIndex(res.bodySite, false).toothIdx !== undefined
      ) {
        toothScopedFindings++;
      } else {
        otherClinical++;
      }
    } else if (e.resourceType !== "Patient" && e.resourceType !== "Practitioner") {
      otherClinical++;
    }
  }

  if (closedDentalObs === 0 && toothScopedFindings === 0) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedDentalProfile(bundle) && otherClinical === 0) return 100;
  if (closedDentalObs > 0 && otherClinical === 0) return 95;
  if (closedDentalObs > 0) return 80;
  return 65;
}

interface ToothDraft {
  statusCc?: Shc2DentalChartCodeableConcept;
  statusBuiltin?: string;
  probing?: [number, number, number, number, number, number];
  margin?: [number, number, number, number, number, number];
  bop?: [boolean, boolean, boolean, boolean, boolean, boolean];
  mobility?: number;
  furcation?: number;
  caries?: Shc2DentalChartSurfaceCC;
  restorations: Array<{
    code: Shc2DentalChartCodeableConcept;
    value: Shc2DentalChartSurfaceCC;
  }>;
}

interface ComputedSummary {
  teethPresent: number;
  teethMissing: number;
  teethImplants: number;
  sitesProbed: number;
  bopTenths: number;
  sitesGe4: number;
  sitesGe6: number;
  maxDepth: number;
  activeCariesTeeth: number;
}

function computeSummary(teeth: Map<number, ToothDraft>): ComputedSummary {
  const s: ComputedSummary = {
    teethPresent: 0,
    teethMissing: 0,
    teethImplants: 0,
    sitesProbed: 0,
    bopTenths: 0,
    sitesGe4: 0,
    sitesGe6: 0,
    maxDepth: 0,
    activeCariesTeeth: 0,
  };
  let bopSites = 0;
  let bopEval = 0;

  for (const t of teeth.values()) {
    if (t.statusBuiltin === "present") s.teethPresent++;
    else if (t.statusBuiltin === "missing") s.teethMissing++;
    else if (t.statusBuiltin === "implant") s.teethImplants++;

    if (t.probing) {
      for (const mm of t.probing) {
        s.sitesProbed++;
        if (mm >= 4) s.sitesGe4++;
        if (mm >= 6) s.sitesGe6++;
        if (mm > s.maxDepth) s.maxDepth = mm;
      }
    }
    if (t.bop) {
      bopEval += 6;
      for (const b of t.bop) {
        if (b) bopSites++;
      }
    }
    if (t.caries) {
      s.activeCariesTeeth++;
    }
  }

  s.bopTenths = bopEval > 0 ? Math.floor((bopSites * 1000 + Math.floor(bopEval / 2)) / bopEval) : 0;
  return s;
}

const STRICT_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "active", "name", "birthDate"]),
  Practitioner: new Set(["resourceType", "id", "meta", "name"]),
  Obs_Summary: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "performer",
    "effectiveDateTime",
    "note",
    "component",
  ]),
  Obs_ToothStatus: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "performer",
    "effectiveDateTime",
    "bodySite",
    "valueCodeableConcept",
  ]),
  Obs_Perio: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "performer",
    "effectiveDateTime",
    "bodySite",
    "component",
  ]),
  Obs_CariesOrRest: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "performer",
    "effectiveDateTime",
    "bodySite",
    "valueCodeableConcept",
  ]),
};

function auditStrictClosedProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 Dental Chart profile)`,
    });
  }
  const allowedBundleKeys = new Set(["resourceType", "id", "meta", "type", "entry"]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 Dental Chart profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 Dental Chart profile`,
        });
      }
    }
  }

  const seenFullUrls = new Set<string>();
  const rawEntries = Array.isArray(bundle.entry) ? bundle.entry : [];
  for (let i = 0; i < rawEntries.length; i++) {
    const ent = rawEntries[i];
    if (!isRecord(ent)) continue;
    for (const ek of Object.keys(ent)) {
      if (ek !== "fullUrl" && ek !== "resource") {
        clinicalUnmapped.push({
          entryIndex: i,
          resourceType: "Bundle",
          path: `entry[${i}].${ek}`,
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 Dental Chart profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 Dental Chart profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 Dental Chart profile`,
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
          reason: `Unresolved reference "${node.reference}" in closed SHC2 Dental Chart profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 Dental Chart profile`,
          });
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "extension" || k === "modifierExtension" || k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `${k} at ${resourceType}.${childPath} is forbidden in closed SHC2 Dental Chart profile`,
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
        reason: "Contained resources are forbidden in closed SHC2 Dental Chart profile",
      });
    }

    const isSummary = e.resourceType === "Observation" && hasCoding(res.code, ["perio-summary"], SYS_DENTAL);
    let keySet: ReadonlySet<string> | undefined = STRICT_ALLOWED_FIELDS[e.resourceType];
    if (e.resourceType === "Observation") {
      if (isSummary) keySet = STRICT_ALLOWED_FIELDS.Obs_Summary;
      else if (hasCoding(res.code, ["tooth-status"], SYS_DENTAL)) keySet = STRICT_ALLOWED_FIELDS.Obs_ToothStatus;
      else if (hasCoding(res.code, ["286546002"], SYS_SNOMED)) keySet = STRICT_ALLOWED_FIELDS.Obs_Perio;
      else keySet = STRICT_ALLOWED_FIELDS.Obs_CariesOrRest;
    }

    if (keySet) {
      for (const k of Object.keys(res)) {
        if (!keySet.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 Dental Chart profile`,
          });
        }
      }
    }

    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile" && !(isSummary && mk === "tag")) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported meta.${mk} field in closed SHC2 Dental Chart profile`,
          });
        }
      }
    }

    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

export function fromBundle(
  bundle: unknown,
  opts?: DentalFromBundleOptions,
): FromBundleResult<Shc2DentalChartCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedDentalProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();

  // 1. Patient
  let patFamily: string | undefined;
  let patGiven: string[] | undefined;
  let patBirthDate: string | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "dental-chart", clinicalUnmapped);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
    patFamily = hn.family;
    patGiven = hn.given?.map((g) => truncateUtf8(g, 48).trim()).filter(Boolean);
    if (patGiven && patGiven.length === 0) patGiven = undefined;

    if (pRes.birthDate !== undefined) {
      patBirthDate = extractIsoDate(pRes.birthDate, 1900, 2099);
      if (!patBirthDate) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: "Patient.birthDate outside YYYY-MM-DD (1900..2099) range; omitted",
        });
      }
    }

    if (Array.isArray(pRes.name) && pRes.name.length > 1) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name",
        reason: `Patient.name has ${pRes.name.length} entries; dental-chart carries first name only`,
      });
    }
    for (const pk of Object.keys(pRes)) {
      if (
        !STRICT_ALLOWED_FIELDS.Patient!.has(pk) &&
        pk !== "text" &&
        pk !== "deceasedBoolean" &&
        pk !== "deceasedDateTime"
      ) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: pk,
          reason: `Patient.${pk} not carried by dental-chart compact model`,
        });
      }
    }
  }

  // 2. Optional Practitioner (examining clinician)
  let pracName: string | undefined;
  let pracEntryIdx: number | undefined;
  const pracEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  if (pracEntries.length > 0) {
    const pe = pracEntries[0]!;
    const prRes = pe.resource;
    let displayName: string | undefined;
    if (Array.isArray(prRes.name) && prRes.name.length > 0 && isRecord(prRes.name[0])) {
      const n0 = prRes.name[0];
      if (typeof n0.text === "string") {
        displayName = sanitizeText(n0.text, { maxBytes: 80, stripControlChars: true });
      }
      if (!displayName && !strict) {
        const parts: string[] = [];
        if (Array.isArray(n0.prefix)) for (const p of n0.prefix) if (typeof p === "string") parts.push(p.trim());
        if (Array.isArray(n0.given)) for (const g of n0.given) if (typeof g === "string") parts.push(g.trim());
        if (typeof n0.family === "string") parts.push(n0.family.trim());
        if (Array.isArray(n0.suffix)) for (const s of n0.suffix) if (typeof s === "string") parts.push(s.trim());
        displayName = sanitizeText(parts.filter(Boolean).join(" "), { maxBytes: 80, stripControlChars: true });
      }
      if (strict && (n0.family !== undefined || n0.given !== undefined || !displayName)) {
        clinicalUnmapped.push({
          entryIndex: pe.entryIndex,
          resourceType: "Practitioner",
          path: "name[0]",
          reason: "Practitioner.name must carry text only in closed SHC2 Dental Chart profile",
        });
      }
    }
    if (displayName) {
      pracName = displayName;
      pracEntryIdx = pe.entryIndex;
      mappedEntries.add(pe.entryIndex);
      checkResourceNarrative(prRes, pe.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(prRes, pe.entryIndex, structuralIgnored);
      for (const pk of Object.keys(prRes)) {
        if (!STRICT_ALLOWED_FIELDS.Practitioner!.has(pk) && pk !== "text") {
          clinicalUnmapped.push({
            entryIndex: pe.entryIndex,
            resourceType: "Practitioner",
            path: pk,
            reason: `Practitioner.${pk} not carried by dental-chart compact model`,
          });
        }
      }
    }
  }

  // 3. Collect Tooth-Level Observations, optional perio-summary, and (non-strict) upstream dental Conditions/Procedures
  const teeth = new Map<number, ToothDraft>();
  const getOrCreateTooth = (ti: number): ToothDraft => {
    let t = teeth.get(ti);
    if (!t) {
      t = { restorations: [] };
      teeth.set(ti, t);
    }
    return t;
  };

  let examDate: string | undefined;
  let sawPerioSummary = false;
  let perioSummaryEntry: IndexedBundleEntry | undefined;
  let summaryNote: string | undefined;
  let mappedAnyDental = false;

  const recordExamDate = (raw: unknown, entryIndex: number, resourceType: string, path: string): boolean => {
    const d = extractIsoDate(raw, 2000, 2099);
    if (!d) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path,
        reason: `${resourceType}.${path} missing valid ISO date (2000..2099)`,
      });
      return false;
    }
    if (strict && typeof raw === "string" && raw.trim() !== d) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path,
        reason: `${resourceType}.${path} must be exact YYYY-MM-DD in closed SHC2 Dental Chart profile`,
      });
      return false;
    }
    if (!examDate) {
      examDate = d;
    } else if (examDate !== d) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path,
        reason: `Date ${d} differs from chart examination date ${examDate} (dental-chart carries a single examDate)`,
      });
    }
    return true;
  };

  const checkPerformerConsistency = (res: FhirResource, entryIndex: number): void => {
    if (!strict) return;
    if (pracEntryIdx !== undefined) {
      const pArr = Array.isArray(res.performer) ? res.performer : [];
      const resolved = pArr.length === 1 ? refMap.resolve(pArr[0], res) : undefined;
      if (!resolved || resolved.entryIndex !== pracEntryIdx) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Observation",
          path: "performer",
          reason: "Observation.performer must reference Bundle Practitioner in closed SHC2 Dental Chart profile",
        });
      }
    } else if (res.performer !== undefined) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: "Observation.performer forbidden without Practitioner in closed SHC2 Dental Chart profile",
      });
    }
  };

  // Pass 3a: perio-summary & tooth-status first
  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    if (hasCoding(res.code, ["perio-summary"], SYS_DENTAL)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "dental-chart", clinicalUnmapped)
      ) {
        continue;
      }
      if (sawPerioSummary) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Duplicate perio-summary Observation ignored",
        });
        continue;
      }
      sawPerioSummary = true;
      perioSummaryEntry = e;
      mappedAnyDental = true;
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      if (hasCodecProvenanceTag(res, "codec-derived")) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "meta.tag",
          reason: "Derived perio-summary provenance tag is written again on the projected summary",
        });
      }
      recordExamDate(res.effectiveDateTime, e.entryIndex, "Observation", "effectiveDateTime");
      checkPerformerConsistency(res, e.entryIndex);

      if (Array.isArray(res.note) && res.note.length > 0 && isRecord(res.note[0])) {
        const cleaned = sanitizeText(res.note[0].text, { stripControlChars: true });
        if (cleaned) {
          if (utf8ByteLength(cleaned) > 128) {
            summaryNote = truncateUtf8(cleaned, 128).trim() || undefined;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "note",
              reason: "Clinical summary note exceeded 128 UTF-8 bytes and was truncated",
            });
          } else {
            summaryNote = cleaned;
          }
        }
        if (res.note.length > 1) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "note",
            reason: `perio-summary had ${res.note.length} notes; dental-chart carries first note only`,
          });
        }
      }
      continue;
    }

    if (hasCoding(res.code, ["tooth-status"], SYS_DENTAL)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "dental-chart", clinicalUnmapped)
      ) {
        continue;
      }
      const tr = resolveToothIndex(res.bodySite, strict);
      if (tr.toothIdx === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "bodySite",
          reason: tr.error ?? "Invalid tooth bodySite; excluded",
        });
        continue;
      }
      const valCc = extractCodeableConcept(res.valueCodeableConcept, CC_OPTS);
      if (!valCc) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: "tooth-status Observation missing valueCodeableConcept; excluded",
        });
        continue;
      }
      const t = getOrCreateTooth(tr.toothIdx);
      if (t.statusCc) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate tooth-status Observation for Tooth #${tr.toothIdx + 1}; ignored`,
        });
        continue;
      }
      t.statusCc = valCc;
      t.statusBuiltin = classifyBuiltinToothStatus(valCc);
      mappedAnyDental = true;
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      recordExamDate(res.effectiveDateTime, e.entryIndex, "Observation", "effectiveDateTime");
      checkPerformerConsistency(res, e.entryIndex);
    }
  }

  // Pass 3b: Perio, Caries, and Restoration Observations
  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    if (mappedEntries.has(e.entryIndex)) continue;
    const res = e.resource;

    // Periodontal Examination (SNOMED#286546002)
    if (hasCoding(res.code, ["286546002"], SYS_SNOMED)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "dental-chart", clinicalUnmapped)
      ) {
        continue;
      }
      const tr = resolveToothIndex(res.bodySite, strict);
      if (tr.toothIdx === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "bodySite",
          reason: tr.error ?? "Invalid perio tooth bodySite; excluded",
        });
        continue;
      }
      const t = getOrCreateTooth(tr.toothIdx);
      if (!t.statusCc) {
        if (strict) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: `Periodontal Observation on Tooth #${tr.toothIdx + 1} requires a tooth-status Observation`,
          });
          continue;
        }
        t.statusCc = { coding: [{ system: SYS_DENTAL, code: "present", display: "Present" }], text: "Present" };
        t.statusBuiltin = "present";
      }
      if (t.statusBuiltin === "missing" || t.statusBuiltin === "unerupted" || t.statusBuiltin === "root-tip") {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Periodontal findings not allowed for tooth status "${t.statusBuiltin}"; excluded`,
        });
        continue;
      }

      const comps = Array.isArray(res.component) ? res.component : [];
      const probing = new Map<SiteCode, number>();
      const margin = new Map<SiteCode, number>();
      const bop = new Map<SiteCode, boolean>();
      let mobility: number | undefined;
      let furcation: number | undefined;

      for (const comp of comps) {
        if (!isRecord(comp)) continue;
        const c0 = isRecord(comp.code) && Array.isArray(comp.code.coding) ? comp.code.coding[0] : undefined;
        const code = isRecord(c0) && c0.system === SYS_DENTAL && typeof c0.code === "string" ? c0.code : undefined;
        if (!code) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: "Unsupported periodontal component code",
            summary: codeableConceptLabel(comp.code),
          });
          continue;
        }
        if (code.startsWith("probing-")) {
          const site = code.slice("probing-".length) as SiteCode;
          const q = validateQuantity(comp.valueQuantity, { label: code, allowedUnits: new Set(["mm"]) });
          if (SITES.includes(site) && q.ok && Number.isInteger(q.value) && q.value >= 0 && q.value <= 15) {
            probing.set(site, q.value);
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${code}]`,
              reason: `Invalid probing depth at ${code} (expected integer 0..15 mm)`,
            });
          }
        } else if (code.startsWith("margin-")) {
          const site = code.slice("margin-".length) as SiteCode;
          const q = validateQuantity(comp.valueQuantity, { label: code, allowedUnits: new Set(["mm"]) });
          if (SITES.includes(site) && q.ok && Number.isInteger(q.value) && q.value >= -10 && q.value <= 10) {
            margin.set(site, q.value);
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${code}]`,
              reason: `Invalid gingival margin at ${code} (expected integer -10..10 mm)`,
            });
          }
        } else if (code.startsWith("bop-")) {
          const site = code.slice("bop-".length) as SiteCode;
          if (SITES.includes(site) && typeof comp.valueBoolean === "boolean") {
            bop.set(site, comp.valueBoolean);
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${code}]`,
              reason: `Invalid BOP value at ${code} (expected boolean)`,
            });
          }
        } else if (code === "mobility") {
          if (typeof comp.valueInteger === "number" && Number.isInteger(comp.valueInteger) && comp.valueInteger >= 0 && comp.valueInteger <= 3) {
            mobility = comp.valueInteger;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[mobility]",
              reason: "Mobility must be integer 0..3",
            });
          }
        } else if (code === "furcation") {
          if (typeof comp.valueInteger === "number" && Number.isInteger(comp.valueInteger) && comp.valueInteger >= 0 && comp.valueInteger <= 3) {
            furcation = comp.valueInteger;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[furcation]",
              reason: "Furcation must be integer 0..3",
            });
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: `component[${code}]`,
            reason: `Unknown periodontal component "${code}"`,
          });
        }
      }

      if (probing.size === 6) {
        t.probing = [
          probing.get("MB")!,
          probing.get("B")!,
          probing.get("DB")!,
          probing.get("ML")!,
          probing.get("L")!,
          probing.get("DL")!,
        ];
      } else if (probing.size > 0) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component[probing-*]",
          reason: `Incomplete probing sites (${probing.size}/6); dental-chart requires all 6 sites (MB, B, DB, ML, L, DL)`,
        });
      }
      if (margin.size === 6) {
        t.margin = [
          margin.get("MB")!,
          margin.get("B")!,
          margin.get("DB")!,
          margin.get("ML")!,
          margin.get("L")!,
          margin.get("DL")!,
        ];
      } else if (margin.size > 0) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component[margin-*]",
          reason: `Incomplete gingival margin sites (${margin.size}/6); dental-chart requires all 6 sites`,
        });
      }
      if (bop.size === 6) {
        t.bop = [
          bop.get("MB")!,
          bop.get("B")!,
          bop.get("DB")!,
          bop.get("ML")!,
          bop.get("L")!,
          bop.get("DL")!,
        ];
      } else if (bop.size > 0) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component[bop-*]",
          reason: `Incomplete BOP sites (${bop.size}/6); dental-chart requires all 6 sites`,
        });
      }
      if (mobility !== undefined) t.mobility = mobility;
      if (furcation !== undefined) t.furcation = furcation;

      mappedAnyDental = true;
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      recordExamDate(res.effectiveDateTime, e.entryIndex, "Observation", "effectiveDateTime");
      checkPerformerConsistency(res, e.entryIndex);
      continue;
    }

    // Active Caries (SNOMED#80967001)
    if (hasCoding(res.code, ["80967001"], SYS_SNOMED)) {
      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "dental-chart", clinicalUnmapped)
      ) {
        continue;
      }
      const tr = resolveToothIndex(res.bodySite, strict);
      if (tr.toothIdx === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "bodySite",
          reason: tr.error ?? "Invalid caries tooth bodySite; excluded",
        });
        continue;
      }
      const t = getOrCreateTooth(tr.toothIdx);
      if (!t.statusCc) {
        if (strict) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: `Caries Observation on Tooth #${tr.toothIdx + 1} requires a tooth-status Observation`,
          });
          continue;
        }
        t.statusCc = { coding: [{ system: SYS_DENTAL, code: "present", display: "Present" }], text: "Present" };
        t.statusBuiltin = "present";
      }
      if (t.statusBuiltin === "missing" || t.statusBuiltin === "implant" || t.statusBuiltin === "unerupted") {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Caries not allowed for tooth status "${t.statusBuiltin}"; excluded`,
        });
        continue;
      }
      const vcc = extractCodeableConcept(res.valueCodeableConcept, SURFACE_CC_OPTS);
      if (!vcc || hasCoding(vcc, ["full-tooth"], SYS_DENTAL)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: "Caries Observation requires valid surface valueCodeableConcept (full-tooth sentinel forbidden)",
        });
        continue;
      }
      t.caries = vcc;
      mappedAnyDental = true;
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      recordExamDate(res.effectiveDateTime, e.entryIndex, "Observation", "effectiveDateTime");
      checkPerformerConsistency(res, e.entryIndex);
      continue;
    }

    // Restoration Observation (dental-chart#restoration-* or closed custom restoration with bodySite + valueCodeableConcept)
    const isClosedRest =
      isRecord(res.code) &&
      Array.isArray(res.code.coding) &&
      res.code.coding.some(
        (c) => isRecord(c) && c.system === SYS_DENTAL && typeof c.code === "string" && c.code.startsWith("restoration-"),
      );
    const hasToothBodySite = res.bodySite !== undefined && resolveToothIndex(res.bodySite, strict).toothIdx !== undefined;
    if (isClosedRest || (hasToothBodySite && isRecord(res.valueCodeableConcept))) {
      // Check if non-strict upstream free-text caries observation (e.g. OHIA observation-mob-decay)
      const labelText = `${codeableConceptLabel(res.code) ?? ""} ${codeableConceptLabel(res.valueCodeableConcept) ?? ""}`;
      if (!strict && !isClosedRest && /\b(caries|decay)\b/i.test(labelText)) {
        if (
          !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
          !checkExactStatus(res, e.entryIndex, "status", "final", "dental-chart", clinicalUnmapped)
        ) {
          continue;
        }
        const tr = resolveToothIndex(res.bodySite, false);
        if (tr.toothIdx !== undefined) {
          const t = getOrCreateTooth(tr.toothIdx);
          if (!t.statusCc) {
            t.statusCc = { coding: [{ system: SYS_DENTAL, code: "present", display: "Present" }], text: "Present" };
            t.statusBuiltin = "present";
          }
          const surfs = extractSurfacesFromText(labelText);
          if (!t.caries) {
            t.caries =
              surfs.length > 0
                ? makeSurfacesCc(surfs)
                : { text: truncateUtf8(codeableConceptLabel(res.valueCodeableConcept) ?? labelText.trim(), 240) };
          }
          mappedAnyDental = true;
          mappedEntries.add(e.entryIndex);
          checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(res, e.entryIndex, structuralIgnored);
          recordExamDate(res.effectiveDateTime, e.entryIndex, "Observation", "effectiveDateTime");
          // Honestly log unmapped clinical narrative/note/encounter on upstream exam finding
          if (Array.isArray(res.note) && res.note.length > 0) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "note",
              reason: "Per-tooth Observation.note not carried by dental-chart compact model",
            });
          }
          if (res.encounter !== undefined) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "encounter",
              reason: "Observation.encounter not carried by dental-chart compact model",
            });
          }
          continue;
        }
      }

      // Skip non-restorative radiographic/diagnostic findings (e.g. periapical radiolucency) in non-strict mode
      if (!strict && !isClosedRest && /\b(radiolucenc|abscess|lesion|fracture|mobility|overjet)\b/i.test(labelText)) {
        continue;
      }

      if (
        !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
        !checkExactStatus(res, e.entryIndex, "status", "final", "dental-chart", clinicalUnmapped)
      ) {
        continue;
      }
      const tr = resolveToothIndex(res.bodySite, strict);
      if (tr.toothIdx === undefined) continue;
      const t = getOrCreateTooth(tr.toothIdx);
      if (!t.statusCc) {
        if (strict) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: `Restoration Observation on Tooth #${tr.toothIdx + 1} requires a tooth-status Observation`,
          });
          continue;
        }
        t.statusCc = { coding: [{ system: SYS_DENTAL, code: "present", display: "Present" }], text: "Present" };
        t.statusBuiltin = "present";
      }
      if (t.statusBuiltin === "unerupted") {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Restorations not allowed on unerupted teeth; excluded",
        });
        continue;
      }
      if (t.restorations.length >= MAX_RESTORATIONS_PER_TOOTH) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Tooth #${tr.toothIdx + 1} exceeds maximum of ${MAX_RESTORATIONS_PER_TOOTH} restorations; excluded`,
        });
        continue;
      }
      const codeCc = extractCodeableConcept(res.code, CC_OPTS);
      const valCc = extractCodeableConcept(res.valueCodeableConcept, SURFACE_CC_OPTS);
      if (!codeCc || !valCc) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Restoration Observation missing code or valueCodeableConcept; excluded",
        });
        continue;
      }
      t.restorations.push({ code: codeCc, value: valCc });
      mappedAnyDental = true;
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      recordExamDate(res.effectiveDateTime, e.entryIndex, "Observation", "effectiveDateTime");
      checkPerformerConsistency(res, e.entryIndex);
    }
  }

  // Pass 3c (non-strict upstream dental IG support): tooth-scoped caries Conditions & completed restorative Procedures
  if (!strict) {
    for (const e of refMap.entries) {
      if (mappedEntries.has(e.entryIndex)) continue;
      const res = e.resource;

      if (e.resourceType === "Condition" && isDentalCariesCondition(res)) {
        const tr = resolveToothIndex(res.bodySite, false);
        if (tr.toothIdx === undefined) continue;
        // Skip inactive/resolved/entered-in-error conditions
        if (
          hasCoding(res.clinicalStatus, ["resolved", "inactive", "remission"]) ||
          hasCoding(res.verificationStatus, ["entered-in-error", "refuted"])
        ) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            reason: "Non-active or refuted dental caries Condition excluded from active caries chart",
            summary: summarizeResource(res),
          });
          continue;
        }
        if (!checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
        const t = getOrCreateTooth(tr.toothIdx);
        if (!t.statusCc) {
          t.statusCc = { coding: [{ system: SYS_DENTAL, code: "present", display: "Present" }], text: "Present" };
          t.statusBuiltin = "present";
        }
        if (!t.caries) {
          const noteText =
            Array.isArray(res.note) && isRecord(res.note[0]) && typeof res.note[0].text === "string"
              ? res.note[0].text
              : "";
          const surfs = extractSurfacesFromText(`${codeableConceptLabel(res.code) ?? ""} ${noteText}`);
          t.caries =
            surfs.length > 0
              ? makeSurfacesCc(surfs)
              : { text: truncateUtf8(codeableConceptLabel(res.code) ?? "Active dental caries (surface unspecified)", 240) };
        }
        mappedAnyDental = true;
        mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, structuralIgnored);
        const condDate = res.recordedDate ?? res.onsetDateTime;
        if (condDate) {
          recordExamDate(condDate, e.entryIndex, "Condition", res.recordedDate ? "recordedDate" : "onsetDateTime");
        }
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "clinicalStatus/verificationStatus/category/note",
          reason: "Projected tooth-level caries Condition into active caries Observation; Condition metadata/notes not carried by dental-chart",
          summary: summarizeResource(res),
        });
        continue;
      }

      if (e.resourceType === "Procedure" && res.status === "completed") {
        const cdt =
          isRecord(res.code) && Array.isArray(res.code.coding)
            ? res.code.coding.find((c) => isRecord(c) && c.system === SYS_CDT && typeof c.code === "string")?.code
            : undefined;
        if (typeof cdt !== "string" || !isRestorativeCdt(cdt)) continue;
        const tr = resolveToothIndex(res.bodySite, false);
        if (tr.toothIdx === undefined) continue;
        if (!checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
        const t = getOrCreateTooth(tr.toothIdx);
        if (!t.statusCc) {
          t.statusCc = { coding: [{ system: SYS_DENTAL, code: "present", display: "Present" }], text: "Present" };
          t.statusBuiltin = "present";
        }
        if (t.restorations.length < MAX_RESTORATIONS_PER_TOOTH) {
          const restCode = mapCdtToRestorationCode(cdt) ?? extractCodeableConcept(res.code, CC_OPTS);
          if (restCode) {
            t.restorations.push({
              code: restCode,
              value: {
                coding: [{ system: SYS_DENTAL, code: "full-tooth", display: "Whole tooth / unspecified surfaces" }],
                text: "Whole tooth",
              },
            });
            mappedAnyDental = true;
            mappedEntries.add(e.entryIndex);
            checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
            recordStructuralMeta(res, e.entryIndex, structuralIgnored);
            const procDate =
              res.performedDateTime ?? (isRecord(res.performedPeriod) ? res.performedPeriod.start : undefined);
            if (procDate) {
              recordExamDate(procDate, e.entryIndex, "Procedure", "performedDateTime");
            }
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Procedure",
              path: "encounter/performer/note",
              reason: `Projected completed dental Procedure (${cdt}) into Tooth #${tr.toothIdx + 1} restoration Observation; Procedure metadata not carried`,
              summary: summarizeResource(res),
            });
          }
        }
      }
    }
  }

  if (!mappedAnyDental) {
    if (strict) {
      auditStrictClosedProfile(bundle, refMap, clinicalUnmapped);
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "entry",
        reason: "No valid closed-profile dental chart Observations found under strict mode",
      });
      throw new FromBundleStrictError(
        `Strict SHC2 Dental Chart projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped)`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error("Bundle contains no mappable dental chart findings for dental-chart");
  }

  // Fallback examDate in non-strict mode from Bundle.timestamp or Encounter if tooth findings lacked dates
  if (!examDate && !strict) {
    examDate = extractIsoDate(bundle.timestamp, 2000, 2099);
  }
  if (!examDate) {
    throw new Error("Dental chart Bundle missing valid examination date (YYYY-MM-DD in 2000..2099)");
  }

  // 4. Verify derived perio-summary components in strict mode
  const computed = computeSummary(teeth);
  if (strict && perioSummaryEntry) {
    const pRes = perioSummaryEntry.resource;
    const comps = Array.isArray(pRes.component) ? pRes.component : [];
    const expectedMap: Record<string, number> = {
      "teeth-present": computed.teethPresent,
      "teeth-missing": computed.teethMissing,
      "teeth-implants": computed.teethImplants,
      "sites-probed": computed.sitesProbed,
      "bop-percent": computed.bopTenths / 10,
      "sites-ge-4mm": computed.sitesGe4,
      "sites-ge-6mm": computed.sitesGe6,
      "max-probing-depth": computed.maxDepth,
      "active-caries-teeth": computed.activeCariesTeeth,
    };
    const seen = new Set<string>();
    for (const c of comps) {
      if (!isRecord(c) || !isRecord(c.code) || !Array.isArray(c.code.coding) || !isRecord(c.code.coding[0])) continue;
      const code = typeof c.code.coding[0].code === "string" ? c.code.coding[0].code : "";
      if (!(code in expectedMap)) {
        clinicalUnmapped.push({
          entryIndex: perioSummaryEntry.entryIndex,
          resourceType: "Observation",
          path: `component[${code}]`,
          reason: `Unknown perio-summary component "${code}"`,
        });
        continue;
      }
      seen.add(code);
      const val = isRecord(c.valueQuantity) && typeof c.valueQuantity.value === "number" ? c.valueQuantity.value : NaN;
      if (Math.abs(val - expectedMap[code]!) > 1e-9) {
        clinicalUnmapped.push({
          entryIndex: perioSummaryEntry.entryIndex,
          resourceType: "Observation",
          path: `component[${code}]`,
          reason: `Derived perio-summary ${code}=${val} disagrees with charted teeth (expected ${expectedMap[code]})`,
        });
      }
    }
    if (seen.size !== 9) {
      clinicalUnmapped.push({
        entryIndex: perioSummaryEntry.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `perio-summary has ${seen.size}/9 required summary components`,
      });
    }
  }

  // 5. Sweep remaining unmapped entries
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );
  for (const e of refMap.entries) {
    if (mappedEntries.has(e.entryIndex) || reportedUnmappedIndices.has(e.entryIndex)) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by dental-chart compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // 6. Strict closed-profile audit
  if (strict) {
    auditStrictClosedProfile(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 Dental Chart projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // 7. Build canonical closed FHIR R4 Shc2DentalChartBundle
  const entries: Shc2DentalChartBundleEntry[] = [];
  let nextIdx = 0;

  // 0: Patient
  const hasPatDemographics = Boolean(patFamily || (patGiven && patGiven.length > 0) || patBirthDate);
  const patOut: Shc2DentalChartPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [PROF_PATIENT] },
    ...(!hasPatDemographics ? { active: true } : {}),
    ...(patFamily || (patGiven && patGiven.length > 0)
      ? { name: [{ ...(patFamily ? { family: patFamily } : {}), ...(patGiven ? { given: patGiven } : {}) }] }
      : {}),
    ...(patBirthDate ? { birthDate: patBirthDate } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patOut });

  // 1: Optional Practitioner
  let pracRef: [{ reference: string }] | undefined;
  if (pracName) {
    const pracOut: Shc2DentalChartPractitioner = {
      resourceType: "Practitioner",
      id: "1",
      meta: { profile: [PROF_PRACTITIONER] },
      name: [{ text: pracName }],
    };
    pracRef = [{ reference: `resource:${nextIdx}` }];
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: pracOut });
  }

  const examCat = [{ coding: [{ system: SYS_OBS_CAT, code: "exam", display: "Exam" }] }];

  // Perio Summary Observation (always emitted so empty-teeth charts and summary notes round-trip cleanly)
  const makeSumComp = (code: string, display: string, value: number, unit: string): Shc2DentalChartObsComponent => ({
    code: { coding: [{ system: SYS_DENTAL, code, display }] },
    valueQuantity: { value, unit, system: SYS_UCUM, code: unit },
  });
  const summaryObs: Shc2DentalChartObservation = {
    resourceType: "Observation",
    id: "perio-summary",
    meta: {
      profile: [PROF_PERIO_SUMMARY],
      tag: [
        {
          system: CODEC_PROVENANCE_SYSTEM,
          code: "codec-derived",
          display: "Computed deterministically by WASM codec from charted tooth findings",
        },
      ],
    },
    status: "final",
    category: examCat,
    code: {
      coding: [{ system: SYS_DENTAL, code: "perio-summary", display: "Periodontal examination summary" }],
      text: "Periodontal examination summary",
    },
    subject: { reference: "resource:0" },
    ...(pracRef ? { performer: pracRef } : {}),
    effectiveDateTime: examDate,
    ...(summaryNote ? { note: [{ text: summaryNote }] } : {}),
    component: [
      makeSumComp("teeth-present", "Teeth present", computed.teethPresent, "{teeth}"),
      makeSumComp("teeth-missing", "Teeth missing", computed.teethMissing, "{teeth}"),
      makeSumComp("teeth-implants", "Dental implants", computed.teethImplants, "{teeth}"),
      makeSumComp("sites-probed", "Periodontal sites probed", computed.sitesProbed, "{sites}"),
      makeSumComp("bop-percent", "Bleeding on probing percentage", computed.bopTenths / 10, "%"),
      makeSumComp("sites-ge-4mm", "Probing sites >= 4 mm", computed.sitesGe4, "{sites}"),
      makeSumComp("sites-ge-6mm", "Probing sites >= 6 mm", computed.sitesGe6, "{sites}"),
      makeSumComp("max-probing-depth", "Maximum probing depth", computed.maxDepth, "mm"),
      makeSumComp("active-caries-teeth", "Teeth with active caries", computed.activeCariesTeeth, "{teeth}"),
    ],
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: summaryObs });

  // Per-tooth Observations in canonical ascending order 1..32
  const sortedToothIndices = [...teeth.keys()].sort((a, b) => a - b);
  for (const ti of sortedToothIndices) {
    const t = teeth.get(ti)!;
    if (!t.statusCc) continue;
    const univ = ti + 1;
    const bodySite = makeCanonicalToothBodySite(ti);

    // Tooth Status
    entries.push({
      fullUrl: `resource:${nextIdx++}`,
      resource: {
        resourceType: "Observation",
        id: `tooth-${univ}`,
        meta: { profile: [PROF_TOOTH_STATUS] },
        status: "final",
        category: examCat,
        code: {
          coding: [{ system: SYS_DENTAL, code: "tooth-status", display: "Tooth status" }],
          text: "Tooth status",
        },
        subject: { reference: "resource:0" },
        ...(pracRef ? { performer: pracRef } : {}),
        effectiveDateTime: examDate,
        bodySite,
        valueCodeableConcept: t.statusCc,
      },
    });

    // Periodontal Exam
    const perioComps: Shc2DentalChartObsComponent[] = [];
    if (t.probing) {
      for (let k = 0; k < 6; k++) {
        const s = SITES[k]!;
        perioComps.push({
          code: { coding: [{ system: SYS_DENTAL, code: `probing-${s}`, display: `Periodontal pocket depth - ${SITE_DISPLAY[s]}` }] },
          valueQuantity: { value: t.probing[k]!, unit: "mm", system: SYS_UCUM, code: "mm" },
        });
      }
    }
    if (t.margin) {
      for (let k = 0; k < 6; k++) {
        const s = SITES[k]!;
        perioComps.push({
          code: { coding: [{ system: SYS_DENTAL, code: `margin-${s}`, display: `Gingival margin - ${SITE_DISPLAY[s]}` }] },
          valueQuantity: { value: t.margin[k]!, unit: "mm", system: SYS_UCUM, code: "mm" },
        });
      }
    }
    if (t.bop) {
      for (let k = 0; k < 6; k++) {
        const s = SITES[k]!;
        perioComps.push({
          code: { coding: [{ system: SYS_DENTAL, code: `bop-${s}`, display: `Bleeding on probing - ${SITE_DISPLAY[s]}` }] },
          valueBoolean: t.bop[k]!,
        });
      }
    }
    if (t.mobility !== undefined) {
      perioComps.push({
        code: { coding: [{ system: SYS_DENTAL, code: "mobility", display: "Tooth mobility (Miller grade)" }] },
        valueInteger: t.mobility,
      });
    }
    if (t.furcation !== undefined) {
      perioComps.push({
        code: { coding: [{ system: SYS_DENTAL, code: "furcation", display: "Furcation involvement grade" }] },
        valueInteger: t.furcation,
      });
    }
    if (perioComps.length > 0) {
      entries.push({
        fullUrl: `resource:${nextIdx++}`,
        resource: {
          resourceType: "Observation",
          id: `perio-${univ}`,
          meta: { profile: [PROF_PERIO] },
          status: "final",
          category: examCat,
          code: {
            coding: [{ system: SYS_SNOMED, code: "286546002", display: "Depth of periodontal pocket" }],
            text: "Periodontal examination",
          },
          subject: { reference: "resource:0" },
          ...(pracRef ? { performer: pracRef } : {}),
          effectiveDateTime: examDate,
          bodySite,
          component: perioComps,
        },
      });
    }

    // Active Caries
    if (t.caries) {
      entries.push({
        fullUrl: `resource:${nextIdx++}`,
        resource: {
          resourceType: "Observation",
          id: `caries-${univ}`,
          meta: { profile: [PROF_CARIES] },
          status: "final",
          category: examCat,
          code: {
            coding: [{ system: SYS_SNOMED, code: "80967001", display: "Dental caries" }],
            text: "Active dental caries",
          },
          subject: { reference: "resource:0" },
          ...(pracRef ? { performer: pracRef } : {}),
          effectiveDateTime: examDate,
          bodySite,
          valueCodeableConcept: t.caries,
        },
      });
    }

    // Restorations
    for (let r = 0; r < t.restorations.length; r++) {
      const rest = t.restorations[r]!;
      entries.push({
        fullUrl: `resource:${nextIdx++}`,
        resource: {
          resourceType: "Observation",
          id: `restoration-${univ}-${r}`,
          meta: { profile: [PROF_RESTORATION] },
          status: "final",
          category: examCat,
          code: rest.code,
          subject: { reference: "resource:0" },
          ...(pracRef ? { performer: pracRef } : {}),
          effectiveDateTime: examDate,
          bodySite,
          valueCodeableConcept: rest.value,
        },
      });
    }
  }

  const closedBundle: Shc2DentalChartBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_DENTAL_CHART_BUNDLE_PROFILE] },
    type: "collection",
    entry: entries,
  };

  return {
    codecName: "dental-chart",
    igLabel: "HL7 FHIR R4 Adult 32-Tooth Periodontal & Restorative Dental Chart",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const DENTAL_CHART_FROM_BUNDLE: FromBundleProcessor<Shc2DentalChartCardContents> = {
  codecName: "dental-chart",
  igLabel: "HL7 FHIR R4 Adult 32-Tooth Periodontal & Restorative Dental Chart",
  canProject,
  fromBundle,
};
