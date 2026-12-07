// Sender-side HL7 FHIR R4 ECG Strip / PHD Waveform Bundle -> closed `EcgStripCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  checkSafetyExtensions,
  CODEC_PROVENANCE_SYSTEM,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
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
  DerivedLimbMdcCode,
  EcgStripCardContents,
  Shc2EcgStripBundle,
  Shc2EcgStripBundleEntry,
  Shc2EcgStripCodeableConcept,
  Shc2EcgStripDerivedLeadObservation,
  Shc2EcgStripDevice,
  Shc2EcgStripInterpretation,
  Shc2EcgStripLeadObservation,
  Shc2EcgStripPatient,
} from "./model.d.ts";

/** Type alias matching `EcgStripCardContents` in `codecs/ecg-strip/model.d.ts`. */
export type Shc2EcgStripCardContents = EcgStripCardContents;

/** Canonical URL of the closed SHC2 ECG Strip Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_ECG_STRIP_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle";

const PROF_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient";
const PROF_DEVICE = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device";
const PROF_LEAD_OBS = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation";
const PROF_DERIVED_OBS = "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation";

const SYS_MDC = "urn:iso:std:iso:11073:10101";
const SYS_LOINC = "http://loinc.org";
const SYS_UCUM = "http://unitsofmeasure.org";
const SYS_OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";

const MAX_LEADS = 12;
const MAX_SAMPLES_PER_LEAD = 12_000;
const MAX_TOTAL_SAMPLES = 24_000;
const MIN_SR = 50;
const MAX_SR = 1000;
const MIN_UV = 1;
const MAX_UV = 1000;

const DERIVED_MDC_SET = new Set<DerivedLimbMdcCode>(["131389", "131390", "131391", "131392"]);
const DERIVED_SPECS: ReadonlyArray<{
  code: DerivedLimbMdcCode;
  display: string;
  text: string;
  calc: (sI: number, sII: number) => number;
}> = [
  { code: "131389", display: "MDC_ECG_ELEC_POTL_III", text: "ECG Lead III", calc: (a, b) => b - a },
  { code: "131390", display: "MDC_ECG_ELEC_POTL_AVR", text: "ECG Lead aVR", calc: (a, b) => Math.trunc(-(a + b) / 2) },
  { code: "131391", display: "MDC_ECG_ELEC_POTL_AVL", text: "ECG Lead aVL", calc: (a, b) => Math.trunc((2 * a - b) / 2) },
  { code: "131392", display: "MDC_ECG_ELEC_POTL_AVF", text: "ECG Lead aVF", calc: (a, b) => Math.trunc((2 * b - a) / 2) },
];

// Standard LOINC ECG waveform codes
const LOINC_ECG_CODES = new Set(["131328", "71575-5", "8601-7", "11524-6", "34534-8"]);

const LEAD_CC_OPTS = {
  maxCodings: 4,
  maxSystem: 160,
  maxCode: 80,
  maxDisplay: 160,
  maxText: 240,
  stripControlChars: true,
} as const;

/** Optional projection settings for `fromBundle`. */
export interface EcgFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_ECG_STRIP_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "ecg-strip";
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

function declaresClosedEcgProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_ECG_STRIP_BUNDLE_PROFILE);
}

const FHIR_DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const FHIR_DATETIME_RE =
  /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2}))?)?)?$/;

function isValidEcgDate(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length < 4 || raw.length > 10) return false;
  const m = FHIR_DATE_RE.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  if (y < 1 || y > 9999) return false;
  if (m[2]) {
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return false;
    if (m[3]) {
      const d = Number(m[3]);
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
    }
  }
  return true;
}

function isValidEcgDateTime(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length < 4 || raw.length > 40) return false;
  const m = FHIR_DATETIME_RE.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  if (y < 1 || y > 9999) return false;
  if (m[2]) {
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return false;
    if (m[3]) {
      const d = Number(m[3]);
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
      if (m[4]) {
        const hh = Number(m[4]);
        const mm = Number(m[5]);
        const ss = Number(m[6]);
        if (hh > 23 || mm > 59 || ss > 59) return false;
      }
    }
  }
  return true;
}

function sanitizeMultilineText(value: unknown, maxBytes: number): { text?: string; truncated?: boolean } {
  if (typeof value !== "string") return {};
  let cleaned = value.replace(/\u0000/g, "");
  // Allow \n (0x0A), \r (0x0D), \t (0x09); strip other ASCII control chars
  cleaned = cleaned.replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ");
  cleaned = cleaned.trim();
  if (!cleaned) return {};
  if (utf8ByteLength(cleaned) > maxBytes) {
    const t = truncateUtf8(cleaned, maxBytes).trim();
    return { text: t || undefined, truncated: true };
  }
  return { text: cleaned, truncated: false };
}

/** Exact integer period-to-sampleRateHz inversion matching `ecg-strip/rust/core/src/json.rs`. */
function inferSampleRateHz(periodMs: number): number | undefined {
  if (typeof periodMs !== "number" || !Number.isFinite(periodMs) || periodMs < 1 || periodMs > 20) {
    return undefined;
  }
  const periodMilli = Math.round(periodMs * 1000);
  if (Math.abs(periodMs * 1000 - periodMilli) > 1e-6) return undefined;
  if (periodMilli < 1000 || periodMilli > 20000) return undefined;

  const fs0 = Math.floor((1_000_000 + Math.floor(periodMilli / 2)) / Math.max(1, periodMilli));
  for (const cand of [fs0 - 1, fs0, fs0 + 1]) {
    if (cand >= MIN_SR && cand <= MAX_SR) {
      const expected = Math.floor((1_000_000 + Math.floor(cand / 2)) / cand);
      if (expected === periodMilli) return cand;
    }
  }
  return undefined;
}

function canonicalPeriodFromSr(sr: number): number {
  return Math.floor((1_000_000 + Math.floor(sr / 2)) / sr) / 1000;
}

function inferExactUvPerUnit(factorMv: number): number | undefined {
  if (typeof factorMv !== "number" || !Number.isFinite(factorMv)) return undefined;
  const uv = Math.round(factorMv * 1000);
  if (Math.abs(factorMv * 1000 - uv) > 1e-6) return undefined;
  if (uv < MIN_UV || uv > MAX_UV) return undefined;
  return uv;
}

/** Returns true if an Observation looks like an ECG waveform lead with `valueSampledData`. */
function isEcgWaveformObservation(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (!isRecord(res.valueSampledData) || typeof res.valueSampledData.data !== "string") return false;

  // Reject known non-ECG PHD waveforms (e.g., SpO2 plethysmogram MDC#150452)
  if (hasCoding(res.code, ["150452", "150456", "149530", "150320", "150604"], SYS_MDC)) {
    return false;
  }

  // Check closed profile URL
  if (
    isRecord(res.meta) &&
    Array.isArray(res.meta.profile) &&
    res.meta.profile.some(
      (p) =>
        p === PROF_LEAD_OBS ||
        p === PROF_DERIVED_OBS,
    )
  ) {
    return true;
  }

  // Check ISO 11073-10101 MDC ECG electrical potential range (131328..131400) or MDC_ECG_* display
  if (isRecord(res.code) && Array.isArray(res.code.coding)) {
    for (const c of res.code.coding) {
      if (!isRecord(c)) continue;
      if (c.system === SYS_MDC && typeof c.code === "string") {
        const n = Number(c.code);
        if (Number.isInteger(n) && n >= 131328 && n <= 131400) return true;
        if (typeof c.display === "string" && c.display.startsWith("MDC_ECG_")) return true;
      }
      if (c.system === SYS_LOINC && typeof c.code === "string" && LOINC_ECG_CODES.has(c.code)) {
        return true;
      }
    }
  }

  // Check voltage origin unit + ECG text label
  const originUnit = isRecord(res.valueSampledData.origin)
    ? String(res.valueSampledData.origin.code ?? res.valueSampledData.origin.unit ?? "").toLowerCase()
    : "";
  const isVoltage = originUnit === "mv" || originUnit === "uv" || originUnit === "µv" || originUnit === "v";
  const label = (codeableConceptLabel(res.code) ?? "").toLowerCase();
  if (isVoltage && (label.includes("ecg") || label.includes("ekg") || label.includes("lead"))) {
    return true;
  }
  return false;
}

function isDerivedLeadObservation(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  return (
    hasCodecProvenanceTag(res, "codec-derived") ||
    (Array.isArray(res.derivedFrom) && res.derivedFrom.length > 0)
  );
}

function leadCodeIdentityKey(cc: Shc2EcgStripCodeableConcept): string {
  const codings = (cc.coding ?? []).map((c) => `${c.system ?? ""}|${c.code ?? ""}|${c.display ?? ""}`);
  return `${codings.join(";")}|${cc.text ?? ""}`;
}

function interpEq(a: Shc2EcgStripInterpretation | undefined, b: Shc2EcgStripInterpretation | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const ac = a.coding?.[0];
  const bc = b.coding?.[0];
  return (
    (a.text ?? "") === (b.text ?? "") &&
    (ac?.system ?? "") === (bc?.system ?? "") &&
    (ac?.code ?? "") === (bc?.code ?? "") &&
    (ac?.display ?? "") === (bc?.display ?? "")
  );
}

function extractInterpretation(
  raw: unknown,
  entryIndex: number,
  clinicalUnmapped: FromBundleUnmappedItem[],
): Shc2EcgStripInterpretation | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  if (raw.length > 1) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "interpretation",
      reason: `Observation.interpretation has ${raw.length} entries; ecg-strip carries first entry only`,
    });
  }
  const first = raw[0];
  if (!isRecord(first)) return undefined;
  let coding: Shc2EcgStripInterpretation["coding"];
  if (Array.isArray(first.coding) && first.coding.length > 0) {
    if (first.coding.length > 1) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "interpretation[0].coding",
        reason: `interpretation.coding has ${first.coding.length} entries; ecg-strip carries first coding only`,
      });
    }
    const c0 = first.coding[0];
    if (isRecord(c0)) {
      const system = sanitizeText(c0.system, { maxBytes: 160, stripControlChars: true });
      const code = sanitizeText(c0.code, { maxBytes: 80, stripControlChars: true });
      const display = sanitizeText(c0.display, { maxBytes: 160, stripControlChars: true });
      if (system || code || display) {
        coding = [{ ...(system ? { system } : {}), ...(code ? { code } : {}), ...(display ? { display } : {}) }];
      }
    }
  }
  const { text, truncated } = sanitizeMultilineText(first.text, 240);
  if (truncated) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "interpretation[0].text",
      reason: "Interpretation text exceeded 240 UTF-8 bytes and was truncated",
    });
  }
  if (!coding?.[0]?.code && !text) return undefined;
  return { ...(coding ? { coding } : {}), ...(text ? { text } : {}) };
}

export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let directLeads = 0;
  let derivedLeads = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition" && hasCoding(res.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (isEcgWaveformObservation(res)) {
        if (isDerivedLeadObservation(res)) derivedLeads++;
        else directLeads++;
      } else {
        otherClinical++;
      }
    } else if (e.resourceType !== "Patient" && e.resourceType !== "Device") {
      otherClinical++;
    }
  }

  if (directLeads === 0) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedEcgProfile(bundle) && otherClinical === 0) return 100;
  if ((directLeads > 0 || derivedLeads > 0) && otherClinical === 0) return 95;
  return 75;
}

const STRICT_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "name", "birthDate"]),
  Device: new Set(["resourceType", "id", "meta", "deviceName", "version"]),
  Obs_Direct: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "valueSampledData",
    "interpretation",
    "note",
    "device",
  ]),
  Obs_Derived: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "valueSampledData",
    "interpretation",
    "note",
    "device",
    "derivedFrom",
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
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 ECG Strip profile)`,
    });
  }
  const allowedBundleKeys = new Set(["resourceType", "id", "meta", "type", "entry"]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 ECG Strip profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 ECG Strip profile`,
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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 ECG Strip profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 ECG Strip profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 ECG Strip profile`,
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
          reason: `Unresolved reference "${node.reference}" in closed SHC2 ECG Strip profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 ECG Strip profile`,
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
          reason: `${k} at ${resourceType}.${childPath} is forbidden in closed SHC2 ECG Strip profile`,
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
        reason: "Contained resources are forbidden in closed SHC2 ECG Strip profile",
      });
    }

    const isDerived = e.resourceType === "Observation" && isDerivedLeadObservation(res);
    let keySet: ReadonlySet<string> | undefined = STRICT_ALLOWED_FIELDS[e.resourceType];
    if (e.resourceType === "Observation") {
      keySet = isDerived ? STRICT_ALLOWED_FIELDS.Obs_Derived : STRICT_ALLOWED_FIELDS.Obs_Direct;
    }
    if (keySet) {
      for (const k of Object.keys(res)) {
        if (!keySet.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 ECG Strip profile`,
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
            reason: `Unsupported meta.${mk} field in closed SHC2 ECG Strip profile`,
          });
        }
      }
    }
    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

interface ParsedLead {
  entryIndex: number;
  resource: FhirResource;
  code: Shc2EcgStripCodeableConcept;
  effectiveDateTime: string;
  sampleRateHz: number;
  uvPerUnit: number;
  samples: number[];
  interpretation?: Shc2EcgStripInterpretation;
  note?: string;
  deviceEntryIndex?: number;
}

const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;

function parseLeadSampledData(
  res: FhirResource,
  entryIndex: number,
  strict: boolean,
  isDerived: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): { sampleRateHz: number; uvPerUnit: number; samples: number[] } | undefined {
  const sd = res.valueSampledData;
  if (!isRecord(sd)) return undefined;

  if (sd.dimensions !== 1) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.dimensions",
      reason: `valueSampledData.dimensions is ${String(sd.dimensions)} (ecg-strip requires dimensions: 1); excluded`,
    });
    return undefined;
  }

  // Log lowerLimit / upperLimit honestly
  if (sd.lowerLimit !== undefined || sd.upperLimit !== undefined) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.lowerLimit/upperLimit",
      reason: "SampledData lowerLimit/upperLimit not carried by closed ecg-strip profile",
    });
  }

  const sr = typeof sd.period === "number" ? inferSampleRateHz(sd.period) : undefined;
  if (sr === undefined) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.period",
      reason: `valueSampledData.period (${String(sd.period)}) does not match an exact integer sample rate in 50..1000 Hz; excluded`,
    });
    return undefined;
  }

  if (!isRecord(sd.origin) || typeof sd.origin.value !== "number" || !Number.isFinite(sd.origin.value)) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.origin",
      reason: "valueSampledData.origin missing finite numeric value; excluded",
    });
    return undefined;
  }

  const rawUnit = String(sd.origin.code ?? sd.origin.unit ?? "").trim();
  const unitLower = rawUnit.toLowerCase();
  let unitToMv: number;
  if (unitLower === "mv") {
    unitToMv = 1;
  } else if (!strict && (unitLower === "uv" || unitLower === "µv")) {
    unitToMv = 0.001;
  } else if (!strict && unitLower === "v") {
    unitToMv = 1000;
  } else {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.origin",
      reason: `Unsupported SampledData origin unit "${rawUnit || "missing"}" (expected UCUM mV); excluded`,
    });
    return undefined;
  }

  if (strict) {
    if (sd.origin.value !== 0 || sd.origin.unit !== "mV" || sd.origin.code !== "mV" || sd.origin.system !== SYS_UCUM) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "valueSampledData.origin",
        reason: "Closed SHC2 ECG Strip profile requires valueSampledData.origin = 0 mV (UCUM)",
      });
      return undefined;
    }
  }

  const rawFactor = typeof sd.factor === "number" && Number.isFinite(sd.factor) ? sd.factor : 1;
  if (rawFactor <= 0) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.factor",
      reason: "valueSampledData.factor must be positive; excluded",
    });
    return undefined;
  }
  const factorMv = rawFactor * unitToMv;
  const originMv = sd.origin.value * unitToMv;

  if (typeof sd.data !== "string" || sd.data.length === 0) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.data",
      reason: "valueSampledData.data is empty; excluded",
    });
    return undefined;
  }

  // Strict spacing / integer token check
  const rawStr = sd.data;
  if (strict) {
    if (rawStr.startsWith(" ") || rawStr.endsWith(" ") || rawStr.includes("  ") || /[^\d -]/.test(rawStr)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "valueSampledData.data",
        reason: "valueSampledData.data contains non-canonical whitespace or non-integer tokens",
      });
      return undefined;
    }
  }

  const hasNonAsciiWs = /[\u00a0\t\r\n]/.test(rawStr);
  const tokens = rawStr.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_SAMPLES_PER_LEAD) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData.data",
      reason: `Sample count ${tokens.length} outside ecg-strip bounds (1..${MAX_SAMPLES_PER_LEAD}); excluded`,
    });
    return undefined;
  }

  const rawVals: number[] = [];
  for (const tok of tokens) {
    if (strict && !CANONICAL_INT_RE.test(tok)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "valueSampledData.data",
        reason: `Non-canonical integer token "${tok}" in valueSampledData.data`,
      });
      return undefined;
    }
    const v = Number(tok);
    if (!Number.isFinite(v)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "valueSampledData.data",
        reason: `Non-numeric token "${tok}" in valueSampledData.data (special tokens E/U/L not supported by lossless ADC codec); excluded`,
      });
      return undefined;
    }
    rawVals.push(v);
  }

  const exactUv = originMv === 0 ? inferExactUvPerUnit(factorMv) : undefined;
  const minBound = isDerived ? -65535 : -32768;
  const maxBound = isDerived ? 65535 : 32767;

  // Fast lossless path: origin === 0 mV, exact integer uvPerUnit in 1..1000, all integer samples in bounds
  if (
    exactUv !== undefined &&
    rawVals.every((v) => Number.isInteger(v) && v >= minBound && v <= maxBound)
  ) {
    if (!strict && hasNonAsciiWs) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "valueSampledData.data",
        reason: "Normalized non-ASCII whitespace (e.g. NBSP) in SampledData.data",
      });
    }
    return { sampleRateHz: sr, uvPerUnit: exactUv, samples: rawVals };
  }

  if (strict) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData",
      reason: "valueSampledData requires origin=0 mV, exact factor 0.001..1 mV (1..1000 uV/LSB), and signed 16-bit integer samples in closed SHC2 ECG Strip profile",
    });
    return undefined;
  }

  // Non-strict rescaling path for upstream PHD waveforms (e.g. non-zero origin or factor > 1 mV)
  const voltagesMv = rawVals.map((v) => originMv + factorMv * v);
  let maxAbsMv = 0;
  for (const mv of voltagesMv) {
    const a = Math.abs(mv);
    if (a > maxAbsMv) maxAbsMv = a;
  }
  const minRequiredUv = Math.max(1, Math.ceil((maxAbsMv * 1000) / 32767));
  if (minRequiredUv > MAX_UV) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "valueSampledData",
      reason: `Waveform amplitude (${maxAbsMv.toFixed(2)} mV) exceeds maximum 16-bit range at 1000 uV/LSB (32.767 V); excluded`,
    });
    return undefined;
  }
  // Prefer clean decimal uV/LSB steps >= minRequiredUv
  const niceSteps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const chosenUv = niceSteps.find((s) => s >= minRequiredUv) ?? minRequiredUv;
  const chosenFactorMv = chosenUv / 1000;
  const rescaled: number[] = [];
  let maxErrMv = 0;
  for (const mv of voltagesMv) {
    const q = Math.round(mv / chosenFactorMv);
    const clamped = Math.max(-32768, Math.min(32767, q));
    rescaled.push(clamped);
    const err = Math.abs(clamped * chosenFactorMv - mv);
    if (err > maxErrMv) maxErrMv = err;
  }

  clinicalUnmapped.push({
    entryIndex,
    resourceType: "Observation",
    path: "valueSampledData",
    reason: `Re-zeroed and rescaled upstream SampledData (origin=${sd.origin.value} ${rawUnit}, factor=${rawFactor}) to origin=0 mV, factor=${chosenFactorMv} mV (${chosenUv} uV/LSB; max quantization delta ${maxErrMv.toFixed(4)} mV)${hasNonAsciiWs ? "; normalized non-ASCII whitespace" : ""}`,
  });

  return { sampleRateHz: sr, uvPerUnit: chosenUv, samples: rescaled };
}

export function fromBundle(
  bundle: unknown,
  opts?: EcgFromBundleOptions,
): FromBundleResult<EcgStripCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedEcgProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }
  checkSafetyExtensions(bundle, { codecName: "ecg-strip" });

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();

  // 1. Patient (optional demographics; closed profile always emits Patient at resource:0)
  let patFamily: string | undefined;
  let patGiven: string[] | undefined;
  let patBirthDate: string | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "ecg-strip", clinicalUnmapped);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 80, maxGiven: 4, stripControlChars: true });
    patFamily = hn.family;
    patGiven = hn.given;

    if (pRes.birthDate !== undefined) {
      if (isValidEcgDate(pRes.birthDate)) {
        patBirthDate = pRes.birthDate;
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: "Patient.birthDate is not a valid FHIR date (YYYY, YYYY-MM, or YYYY-MM-DD); omitted",
        });
      }
    }

    if (Array.isArray(pRes.name) && pRes.name.length > 1) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name",
        reason: `Patient.name has ${pRes.name.length} entries; ecg-strip carries first name only`,
      });
    }
    for (const pk of Object.keys(pRes)) {
      if (
        !STRICT_ALLOWED_FIELDS.Patient!.has(pk) &&
        pk !== "text" &&
        pk !== "deceasedBoolean" &&
        pk !== "deceasedDateTime" &&
        pk !== "active"
      ) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: pk,
          reason: `Patient.${pk} not carried by ecg-strip compact model`,
        });
      }
    }
  }

  // 2. Scan Lead Observations (direct vs codec-derived)
  const directLeads: ParsedLead[] = [];
  const derivedLeads: ParsedLead[] = [];
  const seenLeadKeys = new Set<string>();

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;
    if (!isEcgWaveformObservation(res)) continue;

    if (
      !checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped) ||
      !checkExactStatus(res, e.entryIndex, "status", "final", "ecg-strip", clinicalUnmapped)
    ) {
      continue;
    }

    const isDerived = isDerivedLeadObservation(res);
    const codeCc = extractCodeableConcept(res.code, LEAD_CC_OPTS);
    if (!codeCc) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "code",
        reason: "ECG Lead Observation missing code; excluded",
      });
      continue;
    }

    if (!isValidEcgDateTime(res.effectiveDateTime)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: "ECG Lead Observation missing valid FHIR effectiveDateTime (4..40 chars); excluded",
      });
      continue;
    }

    const sdParsed = parseLeadSampledData(res, e.entryIndex, strict, isDerived, clinicalUnmapped);
    if (!sdParsed) continue;

    const interp = extractInterpretation(res.interpretation, e.entryIndex, clinicalUnmapped);
    let note: string | undefined;
    if (Array.isArray(res.note) && res.note.length > 0 && isRecord(res.note[0])) {
      const { text, truncated } = sanitizeMultilineText(res.note[0].text, 240);
      note = text;
      if (truncated) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: "ECG Observation note exceeded 240 UTF-8 bytes and was truncated",
        });
      }
      if (res.note.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: `ECG Observation had ${res.note.length} notes; ecg-strip carries first note only`,
        });
      }
    }

    let deviceEntryIndex: number | undefined;
    if (res.device !== undefined) {
      const resolvedDev = refMap.resolve(res.device, res);
      if (resolvedDev && resolvedDev.resourceType === "Device" && resolvedDev.entryIndex >= 0) {
        deviceEntryIndex = resolvedDev.entryIndex;
      }
    }

    // Log extra non-closed Observation fields (e.g. performer, extension on PHD RTSA)
    for (const ok of Object.keys(res)) {
      const allowed = isDerived ? STRICT_ALLOWED_FIELDS.Obs_Derived! : STRICT_ALLOWED_FIELDS.Obs_Direct!;
      if (!allowed.has(ok) && ok !== "text") {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: ok,
          reason: `Observation.${ok} not carried by ecg-strip compact model`,
        });
      }
    }

    const parsedLead: ParsedLead = {
      entryIndex: e.entryIndex,
      resource: res,
      code: codeCc,
      effectiveDateTime: res.effectiveDateTime,
      sampleRateHz: sdParsed.sampleRateHz,
      uvPerUnit: sdParsed.uvPerUnit,
      samples: sdParsed.samples,
      interpretation: interp,
      note,
      deviceEntryIndex,
    };

    if (isDerived) {
      derivedLeads.push(parsedLead);
    } else {
      const lKey = leadCodeIdentityKey(codeCc);
      if (seenLeadKeys.has(lKey)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ECG lead "${codeableConceptLabel(codeCc) ?? lKey}"; excluded`,
        });
        continue;
      }
      if (directLeads.length >= MAX_LEADS) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `ECG lead exceeds maximum of ${MAX_LEADS} leads; excluded`,
        });
        continue;
      }
      seenLeadKeys.add(lKey);
      directLeads.push(parsedLead);
    }
  }

  if (directLeads.length === 0) {
    if (strict && clinicalUnmapped.length > 0) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 ECG Strip projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error(
      "Bundle contains no discrete ECG valueSampledData waveform Observations for ecg-strip (PDF attachments and narrative-only ECG reports cannot be projected into lossless ADC strips)",
    );
  }

  // 3. Enforce shared strip metadata across direct leads
  const lead0 = directLeads[0]!;
  const stripDateTime = lead0.effectiveDateTime;
  const stripSr = lead0.sampleRateHz;
  const stripUv = lead0.uvPerUnit;
  const stripNumSamples = lead0.samples.length;
  const stripInterp = lead0.interpretation;
  const stripNote = lead0.note;

  const keptDirect: ParsedLead[] = [lead0];
  let totalSamples = lead0.samples.length;

  for (let i = 1; i < directLeads.length; i++) {
    const l = directLeads[i]!;
    let mismatchReason: string | undefined;
    if (l.effectiveDateTime !== stripDateTime) {
      mismatchReason = `Lead effectiveDateTime (${l.effectiveDateTime}) differs from lead 0 (${stripDateTime})`;
    } else if (l.sampleRateHz !== stripSr) {
      mismatchReason = `Lead sample rate (${l.sampleRateHz} Hz) differs from lead 0 (${stripSr} Hz)`;
    } else if (l.uvPerUnit !== stripUv) {
      mismatchReason = `Lead voltage scale (${l.uvPerUnit} uV/LSB) differs from lead 0 (${stripUv} uV/LSB)`;
    } else if (l.samples.length !== stripNumSamples) {
      mismatchReason = `Lead sample count (${l.samples.length}) differs from lead 0 (${stripNumSamples})`;
    } else if (!interpEq(l.interpretation, stripInterp)) {
      mismatchReason = "Lead interpretation differs from lead 0 (ecg-strip shares one interpretation across all leads)";
    } else if ((l.note ?? "") !== (stripNote ?? "")) {
      mismatchReason = "Lead note differs from lead 0 (ecg-strip shares one note across all leads)";
    } else if (totalSamples + l.samples.length > MAX_TOTAL_SAMPLES) {
      mismatchReason = `Total samples exceed ecg-strip maximum of ${MAX_TOTAL_SAMPLES}`;
    }

    if (mismatchReason) {
      clinicalUnmapped.push({
        entryIndex: l.entryIndex,
        resourceType: "Observation",
        reason: `${mismatchReason}; excluded`,
        summary: summarizeResource(l.resource),
      });
      continue;
    }
    totalSamples += l.samples.length;
    keptDirect.push(l);
  }

  for (const l of keptDirect) {
    mappedEntries.add(l.entryIndex);
    checkResourceNarrative(l.resource, l.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(l.resource, l.entryIndex, structuralIgnored);
  }

  // 4. Verify optional 4 codec-derived Einthoven/Goldberger limb leads (III, aVR, aVL, aVF)
  let emitDerivedLimbLeads = false;
  if (derivedLeads.length > 0) {
    const isDirectIAndII =
      keptDirect.length === 2 &&
      hasCoding(keptDirect[0]!.code, ["131329"], SYS_MDC) &&
      hasCoding(keptDirect[1]!.code, ["131330"], SYS_MDC);

    if (!isDirectIAndII || derivedLeads.length !== 4) {
      for (const dl of derivedLeads) {
        clinicalUnmapped.push({
          entryIndex: dl.entryIndex,
          resourceType: "Observation",
          reason:
            "Codec-derived limb leads require exactly 2 direct leads [I, II] and all 4 derived leads (III, aVR, aVL, aVF); excluded",
          summary: summarizeResource(dl.resource),
        });
      }
    } else {
      const sI = keptDirect[0]!.samples;
      const sII = keptDirect[1]!.samples;
      const idxI = keptDirect[0]!.entryIndex;
      const idxII = keptDirect[1]!.entryIndex;
      const seenDerived = new Set<string>();
      let allDerivedValid = true;

      for (const dl of derivedLeads) {
        const mdcCode = dl.code.coding?.[0]?.system === SYS_MDC ? dl.code.coding[0].code : undefined;
        const spec = DERIVED_SPECS.find((s) => s.code === mdcCode);
        if (!spec || !DERIVED_MDC_SET.has(spec.code) || seenDerived.has(spec.code)) {
          allDerivedValid = false;
          clinicalUnmapped.push({
            entryIndex: dl.entryIndex,
            resourceType: "Observation",
            reason: "Derived limb lead code is invalid or duplicate",
          });
          continue;
        }
        seenDerived.add(spec.code);

        // Verify metadata & derivedFrom
        const df = Array.isArray(dl.resource.derivedFrom) ? dl.resource.derivedFrom : [];
        const r0 = df.length === 2 ? refMap.resolve(df[0], dl.resource)?.entryIndex : undefined;
        const r1 = df.length === 2 ? refMap.resolve(df[1], dl.resource)?.entryIndex : undefined;
        const refsOk = (r0 === idxI && r1 === idxII) || (r0 === idxII && r1 === idxI);
        if (
          !refsOk ||
          !hasCodecProvenanceTag(dl.resource, "codec-derived") ||
          dl.effectiveDateTime !== stripDateTime ||
          dl.sampleRateHz !== stripSr ||
          dl.uvPerUnit !== stripUv ||
          dl.samples.length !== stripNumSamples ||
          !interpEq(dl.interpretation, stripInterp) ||
          (dl.note ?? "") !== (stripNote ?? "")
        ) {
          allDerivedValid = false;
          clinicalUnmapped.push({
            entryIndex: dl.entryIndex,
            resourceType: "Observation",
            reason: "Derived limb lead metadata, provenance tag, or derivedFrom references disagree with direct leads I/II",
          });
          continue;
        }

        // Exact integer sample-by-sample Einthoven/Goldberger verification
        let sampleMatch = true;
        for (let k = 0; k < stripNumSamples; k++) {
          if (dl.samples[k] !== spec.calc(sI[k]!, sII[k]!)) {
            sampleMatch = false;
            break;
          }
        }
        if (!sampleMatch) {
          allDerivedValid = false;
          clinicalUnmapped.push({
            entryIndex: dl.entryIndex,
            resourceType: "Observation",
            path: "valueSampledData.data",
            reason: `Derived limb lead ${spec.text} samples do not match exact integer Einthoven/Goldberger equation`,
          });
          continue;
        }

        mappedEntries.add(dl.entryIndex);
        checkResourceNarrative(dl.resource, dl.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(dl.resource, dl.entryIndex, structuralIgnored);
        structuralIgnored.push({
          entryIndex: dl.entryIndex,
          resourceType: "Observation",
          path: "meta.tag",
          reason: "Codec-derived limb lead provenance tag re-synthesized by ecg-strip codec",
        });
      }

      if (allDerivedValid && seenDerived.size === 4) {
        emitDerivedLimbLeads = true;
      }
    }
  }

  // 5. Optional Device (prefer one referenced by kept leads)
  const keptDevIndices = new Set(
    keptDirect.map((l) => l.deviceEntryIndex).filter((x): x is number => x !== undefined),
  );
  const devEntry =
    refMap.entries.find((e) => e.resourceType === "Device" && keptDevIndices.has(e.entryIndex)) ??
    refMap.entries.find((e) => e.resourceType === "Device");

  let deviceName: string | undefined;
  let deviceVersion: string | undefined;
  if (devEntry) {
    const dRes = devEntry.resource;
    if (Array.isArray(dRes.deviceName) && dRes.deviceName.length > 0 && isRecord(dRes.deviceName[0])) {
      deviceName = sanitizeText(dRes.deviceName[0].name, { maxBytes: 160, stripControlChars: true });
      if (strict && dRes.deviceName[0].type !== "user-friendly-name") {
        clinicalUnmapped.push({
          entryIndex: devEntry.entryIndex,
          resourceType: "Device",
          path: "deviceName[0].type",
          reason: 'Device.deviceName.type must be "user-friendly-name" in closed SHC2 ECG Strip profile',
        });
      }
    }
    if (!deviceName && !strict) {
      const mfr = sanitizeText(dRes.manufacturer, { maxBytes: 80, stripControlChars: true });
      const mod = sanitizeText(dRes.modelNumber, { maxBytes: 80, stripControlChars: true });
      deviceName = sanitizeText([mfr, mod].filter(Boolean).join(" ") || codeableConceptLabel(dRes.type), {
        maxBytes: 160,
        stripControlChars: true,
      });
    }
    if (Array.isArray(dRes.version) && dRes.version.length > 0 && isRecord(dRes.version[0])) {
      deviceVersion = sanitizeText(dRes.version[0].value, { maxBytes: 80, stripControlChars: true });
      if (dRes.version.length > 1) {
        clinicalUnmapped.push({
          entryIndex: devEntry.entryIndex,
          resourceType: "Device",
          path: "version",
          reason: `Device.version has ${dRes.version.length} entries; ecg-strip carries first entry only`,
        });
      }
    }
    if (deviceName) {
      mappedEntries.add(devEntry.entryIndex);
      checkResourceNarrative(dRes, devEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(dRes, devEntry.entryIndex, structuralIgnored);
      for (const dk of Object.keys(dRes)) {
        if (!STRICT_ALLOWED_FIELDS.Device!.has(dk) && dk !== "text") {
          clinicalUnmapped.push({
            entryIndex: devEntry.entryIndex,
            resourceType: "Device",
            path: dk,
            reason: `Device.${dk} not carried by ecg-strip compact model`,
          });
        }
      }
    }
  }

  if (strict) {
    for (const l of keptDirect) {
      if (devEntry && deviceName && l.deviceEntryIndex !== devEntry.entryIndex) {
        clinicalUnmapped.push({
          entryIndex: l.entryIndex,
          resourceType: "Observation",
          path: "device",
          reason: "Observation.device must reference Bundle Device in closed SHC2 ECG Strip profile",
        });
      } else if ((!devEntry || !deviceName) && l.resource.device !== undefined) {
        clinicalUnmapped.push({
          entryIndex: l.entryIndex,
          resourceType: "Observation",
          path: "device",
          reason: "Observation.device forbidden without Device entry in closed SHC2 ECG Strip profile",
        });
      }
    }
  }

  // 6. Sweep remaining unmapped entries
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
      reason: `Resource type ${e.resourceType} is not supported by ecg-strip compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // 7. Strict closed-profile audit
  if (strict) {
    auditStrictClosedProfile(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 ECG Strip projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // 8. Build canonical closed FHIR R4 Shc2EcgStripBundle
  const entries: Shc2EcgStripBundleEntry[] = [];
  let nextIdx = 0;

  // 0: Patient
  const patOut: Shc2EcgStripPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [PROF_PATIENT] },
    ...(patFamily || (patGiven && patGiven.length > 0)
      ? { name: [{ ...(patFamily ? { family: patFamily } : {}), ...(patGiven ? { given: patGiven } : {}) }] }
      : {}),
    ...(patBirthDate ? { birthDate: patBirthDate } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patOut });

  // 1: Optional Device
  let devRef: { reference: string } | undefined;
  if (deviceName) {
    const devOut: Shc2EcgStripDevice = {
      resourceType: "Device",
      id: "1",
      meta: { profile: [PROF_DEVICE] },
      deviceName: [{ name: deviceName, type: "user-friendly-name" }],
      ...(deviceVersion ? { version: [{ value: deviceVersion }] } : {}),
    };
    devRef = { reference: `resource:${nextIdx}` };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: devOut });
  }

  const procCat = [
    {
      coding: [
        {
          system: SYS_OBS_CAT as "http://terminology.hl7.org/CodeSystem/observation-category",
          code: "procedure" as const,
          display: "Procedure",
        },
      ],
    },
  ];
  const canonicalPeriod = canonicalPeriodFromSr(stripSr);
  const canonicalFactor = stripUv / 1000;
  const firstDirectIdx = nextIdx;

  // Direct lead Observations
  for (const l of keptDirect) {
    const obsId = String(nextIdx);
    const leadObs: Shc2EcgStripLeadObservation = {
      resourceType: "Observation",
      id: obsId,
      meta: { profile: [PROF_LEAD_OBS] },
      status: "final",
      category: procCat,
      code: l.code,
      subject: { reference: "resource:0" },
      effectiveDateTime: stripDateTime,
      valueSampledData: {
        origin: { value: 0, unit: "mV", system: SYS_UCUM, code: "mV" },
        period: canonicalPeriod,
        factor: canonicalFactor,
        dimensions: 1,
        data: l.samples.join(" "),
      },
      ...(stripInterp ? { interpretation: [stripInterp] } : {}),
      ...(stripNote ? { note: [{ text: stripNote }] } : {}),
      ...(devRef ? { device: devRef } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: leadObs });
  }

  // Optional 4 codec-derived limb lead Observations (III, aVR, aVL, aVF)
  if (emitDerivedLimbLeads) {
    const sI = keptDirect[0]!.samples;
    const sII = keptDirect[1]!.samples;
    const derivedFrom = [
      { reference: `resource:${firstDirectIdx}` },
      { reference: `resource:${firstDirectIdx + 1}` },
    ];
    for (const spec of DERIVED_SPECS) {
      const obsId = String(nextIdx);
      const derivedSamples: number[] = new Array(stripNumSamples);
      for (let k = 0; k < stripNumSamples; k++) {
        derivedSamples[k] = spec.calc(sI[k]!, sII[k]!);
      }
      const dObs: Shc2EcgStripDerivedLeadObservation = {
        resourceType: "Observation",
        id: obsId,
        meta: {
          profile: [PROF_DERIVED_OBS],
          tag: [
            {
              system: CODEC_PROVENANCE_SYSTEM,
              code: "codec-derived",
              display: "Derived by codec from leads I and II via Einthoven/Goldberger equations",
            },
          ],
        },
        status: "final",
        category: procCat,
        code: {
          coding: [{ system: SYS_MDC, code: spec.code, display: spec.display }],
          text: spec.text,
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: stripDateTime,
        valueSampledData: {
          origin: { value: 0, unit: "mV", system: SYS_UCUM, code: "mV" },
          period: canonicalPeriod,
          factor: canonicalFactor,
          dimensions: 1,
          data: derivedSamples.join(" "),
        },
        ...(stripInterp ? { interpretation: [stripInterp] } : {}),
        ...(stripNote ? { note: [{ text: stripNote }] } : {}),
        ...(devRef ? { device: devRef } : {}),
        derivedFrom,
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: dObs });
    }
  }

  const closedBundle: Shc2EcgStripBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_ECG_STRIP_BUNDLE_PROFILE] },
    type: "collection",
    entry: entries,
  };

  return {
    codecName: "ecg-strip",
    igLabel: "HL7 FHIR R4 Lossless Clinical ECG Rhythm Strip (ISO 11073-10101 MDC SampledData)",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const ECG_STRIP_FROM_BUNDLE: FromBundleProcessor<EcgStripCardContents> = {
  codecName: "ecg-strip",
  igLabel: "HL7 FHIR R4 Lossless Clinical ECG Rhythm Strip (ISO 11073-10101 MDC SampledData)",
  canProject,
  fromBundle,
};
