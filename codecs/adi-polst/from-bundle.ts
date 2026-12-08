// Sender-side HL7 FHIR R4 Advance Directive / POLST Bundle (PACIO ADI 2.0.0-ballot & National POLST)
// -> closed `Shc2AdiPolstCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkNarrativeObject,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  checkSafetyExtensions,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  FromBundleSafetyError,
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
  AdiRevokeStatus,
  AdministrativeGender,
  GoalLifecycleStatus,
  OrderIntent,
  Shc2AdiPolstAttester,
  Shc2AdiPolstBundle,
  Shc2AdiPolstBundleEntry,
  Shc2AdiPolstCardContents,
  Shc2AdiPolstCodeableConcept,
  Shc2AdiPolstComposition,
  Shc2AdiPolstCompositionSection,
  Shc2AdiPolstConsent,
  Shc2AdiPolstConsentActor,
  Shc2AdiPolstDocumentRevokeStatusExtension,
  Shc2AdiPolstEnclosedPreconditionExtension,
  Shc2AdiPolstGoal,
  Shc2AdiPolstIdentifier,
  Shc2AdiPolstOrder,
  Shc2AdiPolstPatient,
  Shc2AdiPolstPractitioner,
  Shc2AdiPolstPreferenceObservation,
  Shc2AdiPolstProvenance,
  Shc2AdiPolstProvenanceAgent,
  Shc2AdiPolstProxy,
  Shc2AdiPolstProxyTelecom,
  Shc2AdiPolstSignature,
} from "./model.d.ts";

/** Canonical URL of the closed SHC2 ADI/POLST Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_ADI_POLST_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle";
const SHC2_ADI_POLST_COMPOSITION_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition";
const SHC2_ADI_POLST_PATIENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-patient";
const SHC2_ADI_POLST_PROXY_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-proxy";
const SHC2_ADI_POLST_CONSENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent";
const SHC2_ADI_POLST_ORDER_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-order";
const SHC2_ADI_POLST_PREF_OBS_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-preference-observation";
const SHC2_ADI_POLST_GOAL_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-goal";
const SHC2_ADI_POLST_PRACTITIONER_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-practitioner";
const SHC2_ADI_POLST_PROVENANCE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-provenance";

const LOINC = "http://loinc.org";
const SCT = "http://snomed.info/sct";
const V3_ROLE = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const V3_NULL = "http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
const V3_DOC_COMP = "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion";
const V3_DATA_OP = "http://terminology.hl7.org/CodeSystem/v3-DataOperation";
const CONSENT_SCOPE = "http://terminology.hl7.org/CodeSystem/consentscope";
const PROV_PART_TYPE = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const V2_0360 = "http://terminology.hl7.org/CodeSystem/v2-0360";
const ASTM_SIG = "urn:iso-astm:E1762-95:2013";
const US_NPI = "http://hl7.org/fhir/sid/us-npi";

const PACIO_PREF_CAT_CS =
  "http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS";
const PACIO_JURISDICTION_EXT =
  "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-jurisdiction-extension";
const PACIO_EFFECTIVE_DATE_EXT =
  "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-effective-date-extension";
const PACIO_REVOKE_STATUS_EXT =
  "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status";
const PACIO_ENCLOSED_PRECONDITION_EXT =
  "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension";

const VALID_REVOKE_STATUSES = new Set<AdiRevokeStatus>(["cancelled", "entered-in-error", "deprecated"]);
const VALID_GOAL_LIFECYCLE_STATUSES = new Set<GoalLifecycleStatus>([
  "proposed",
  "planned",
  "accepted",
  "active",
  "on-hold",
  "completed",
  "cancelled",
  "rejected",
]);
const VALID_ORDER_INTENTS = new Set<OrderIntent>(["order", "directive"]);

const UNSPECIFIED_JURISDICTION = "Unspecified jurisdiction";

const ADI_DOC_TYPE_CODES = new Set([
  "100821-8", // National POLST form: portable medical order panel
  "42348-3", // Advance Healthcare Directives
  "75320-2", // Advance directive
  "81334-5", // Patient Personal advance care plan (PACIO ADI)
  "86533-7", // Patient Living will
  "64298-3", // Power of attorney
  "93037-0", // Portable Medical Order Form
]);

const ADI_CONSENT_SCOPE_CODES = new Set([
  "adr", // consentscope#adr
  "75786-4", // LOINC Powers granted to healthcare agent [Reported]
]);

const ADI_CONSENT_CATEGORY_CODES = new Set([
  "42348-3",
  "100821-8",
  "75320-2",
  "acd", // consentcategorycodes#acd
  "dnr",
  "hcd",
]);

const POLST_ORDER_CAT_CODES = new Set(["93037-0", "100822-6", "100823-4", "100825-9", "100826-7"]);
const POLST_RESUSC_CODES = new Set([
  "304252001", // For resuscitation
  "304253006", // Not for resuscitation
  "133918004", // Comfort measures
  "LA33470-8", // Attempt resuscitation/CPR (PACIO ADI 2.0 PMO)
  "LA33471-6", // Do not attempt resuscitation/DNR (PACIO ADI 2.0 PMO)
  "LA33473-2", // Full treatments
  "LA33474-0", // Selective treatments
  "LA33475-7", // Comfort-focused treatments
]);

const ADI_PREF_OBS_CODES = new Set([
  "75781-5", // Organ donation
  "75782-3", // Autopsy
  "75780-7", // Preferred location to spend final days
  "81364-2", // Religious or cultural beliefs
]);

const PACIO_EXTRA_OBS_CODES = new Set([
  "75775-7",
  "75776-5",
  "75777-3",
  "75778-1",
  "75779-9",
  "77352-3",
  "81356-8",
  "81360-0",
  "81361-8",
  "81362-6",
  "81365-9",
  "81366-7",
  "81380-8",
  "42348-3",
]);

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);

const ADI_CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

const BUILTIN_REL_DISPLAY: Readonly<Record<string, { system: string; display: string }>> = {
  SPS: { system: V3_ROLE, display: "spouse" },
  CHILD: { system: V3_ROLE, display: "child" },
  PRN: { system: V3_ROLE, display: "parent" },
  SIB: { system: V3_ROLE, display: "sibling" },
  DOMPART: { system: V3_ROLE, display: "domestic partner" },
  FRND: { system: V3_ROLE, display: "unrelated friend" },
  POWATT: { system: V3_ROLE, display: "power of attorney" },
  GUARD: { system: V3_ROLE, display: "guardian" },
  OTH: { system: V3_NULL, display: "other" },
};

const BUILTIN_SCOPE_TEXTS = new Set([
  "Full healthcare authority",
  "End-of-life decisions only",
  "Full healthcare including mental health",
]);

const FHIR_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

/** Optional projection settings for `fromBundle`. */
export interface AdiPolstFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_ADI_POLST_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "adi-polst";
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

function declaresClosedAdiProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_ADI_POLST_BUNDLE_PROFILE);
}

function isValidFhirInstant(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length < 20 || raw.length > 64) return false;
  const m = FHIR_INSTANT_RE.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6]);
  if (y < 1900 || y > 2155 || mo < 1 || mo > 12 || hh > 23 || mm > 59 || ss > 60) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  const tz = m[8]!;
  if (tz !== "Z") {
    const oh = Number(tz.slice(1, 3));
    const om = Number(tz.slice(4, 6));
    if (oh > 14 || (oh === 14 && om !== 0) || om > 59) return false;
  }
  return true;
}

function extractAdiDate(raw: unknown): string | undefined {
  return extractIsoDate(raw, 1900, 2155);
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function makeSectionNarrative(items: string[]): { status: "generated"; div: string } {
  const lis = items.map((item) => `<li>${escapeXml(item)}</li>`).join("");
  return {
    status: "generated",
    div: `<div xmlns="http://www.w3.org/1999/xhtml"><ul>${lis}</ul></div>`,
  };
}

function hasSystemCode(cc: unknown, system: string, code: string): boolean {
  return hasCoding(cc, [code], system);
}

function isAdiComposition(res: FhirResource): boolean {
  if (res.resourceType !== "Composition") return false;
  if (hasCoding(res.type, ADI_DOC_TYPE_CODES)) return true;
  if (Array.isArray(res.category) && res.category.some((c) => hasCoding(c, ADI_DOC_TYPE_CODES))) {
    return true;
  }
  if (
    Array.isArray(res.section) &&
    res.section.some(
      (s) =>
        isRecord(s) &&
        hasCoding(s.code, ["93037-0", "81335-2", "81337-8", "81338-6", "81336-0", "81339-4"]),
    )
  ) {
    return true;
  }
  return false;
}

function isAdiConsent(res: FhirResource): boolean {
  if (res.resourceType !== "Consent") return false;
  if (hasCoding(res.scope, ADI_CONSENT_SCOPE_CODES)) return true;
  if (Array.isArray(res.category) && res.category.some((c) => hasCoding(c, ADI_CONSENT_CATEGORY_CODES))) {
    return true;
  }
  return false;
}

function isPolstServiceRequest(res: FhirResource): boolean {
  if (res.resourceType !== "ServiceRequest") return false;
  if (Array.isArray(res.category) && res.category.some((c) => hasCoding(c, POLST_ORDER_CAT_CODES))) {
    return true;
  }
  if (hasCoding(res.code, POLST_RESUSC_CODES)) return true;
  return false;
}

function isAdiPreferenceObservation(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (hasCoding(res.code, ADI_PREF_OBS_CODES)) return true;
  if (
    Array.isArray(res.category) &&
    res.category.some((c) =>
      hasCoding(c, ["81337-8", "care-experience-preference", "intervention-preference"]),
    )
  ) {
    return true;
  }
  if (hasCoding(res.code, PACIO_EXTRA_OBS_CODES)) return true;
  return false;
}

function isAdiPersonalGoal(res: FhirResource): boolean {
  if (res.resourceType !== "Goal") return false;
  return Array.isArray(res.category) && res.category.some((c) => hasCoding(c, ["87528-6", "81363-4"]));
}

function isHealthcareAgentRelatedPerson(res: FhirResource): boolean {
  if (res.resourceType !== "RelatedPerson") return false;
  if (
    Array.isArray(res.relationship) &&
    res.relationship.some((r) => hasCoding(r, ["HPOWATT", "75783-1", "75784-9", "75785-6"]))
  ) {
    return true;
  }
  return false;
}

// Pure browser-safe synchronous SHA-256 + RFC 4122 UUID v5 matching `patient_default_uuid` in Rust `model.rs`
// so `fromBundle()` always emits a valid US Core 8.0.0 `Patient.identifier` (1..1) that folds to 0 wire bytes.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Sync(msg: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = msg.length * 8;
  const padLen = ((msg.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0, false); odv.setUint32(4, h1, false);
  odv.setUint32(8, h2, false); odv.setUint32(12, h3, false);
  odv.setUint32(16, h4, false); odv.setUint32(20, h5, false);
  odv.setUint32(24, h6, false); odv.setUint32(28, h7, false);
  return out;
}

function isoDateToDays1900(iso: string): number {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1900, 0, 1)) / 86_400_000);
}

function computeDefaultPatientIdentifier(family: string, given: string[], birthDate: string): Shc2AdiPolstIdentifier {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [enc.encode("shc2-adi-patient\0"), enc.encode(family), new Uint8Array([0])];
  for (const g of given) {
    parts.push(enc.encode(g), new Uint8Array([0]));
  }
  const daysBuf = new Uint8Array(4);
  new DataView(daysBuf.buffer).setUint32(0, isoDateToDays1900(birthDate), true);
  parts.push(daysBuf);
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const raw = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    raw.set(p, pos);
    pos += p.length;
  }
  const digest = sha256Sync(raw);
  const b = digest.slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  return { system: "urn:ietf:rfc:3986", value: `urn:uuid:${uuid}` };
}

function makeSimpleNarrative(text: string): { status: "generated"; div: string } {
  return {
    status: "generated",
    div: `<div xmlns="http://www.w3.org/1999/xhtml">${escapeXml(text)}</div>`,
  };
}

function extractEnclosedPrecondition(
  extensions: unknown,
  entryIndex: number,
  resourceType: string,
  path: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): Shc2AdiPolstCodeableConcept | undefined {
  if (!Array.isArray(extensions)) return undefined;
  let found: Shc2AdiPolstCodeableConcept | undefined;
  for (let i = 0; i < extensions.length; i++) {
    const ext = extensions[i];
    if (!isRecord(ext) || ext.url !== PACIO_ENCLOSED_PRECONDITION_EXT) continue;
    const rawText = isRecord(ext.valueCodeableConcept) && typeof ext.valueCodeableConcept.text === "string"
      ? sanitizeText(ext.valueCodeableConcept.text, { stripControlChars: true })
      : undefined;
    const cc = extractCodeableConcept(ext.valueCodeableConcept, ADI_CC_OPTS);
    if (!cc) {
      throw new FromBundleSafetyError(
        `[adi-polst] Safety-blocked projection: malformed adi-enclosedPrecondition-extension on ${resourceType}[${entryIndex}].${path}[${i}]`,
        [
          {
            kind: "safety-extension",
            resourceType,
            entryIndex,
            path: `${path}[${i}]`,
            url: PACIO_ENCLOSED_PRECONDITION_EXT,
            reason: "adi-enclosedPrecondition-extension missing representable valueCodeableConcept",
          },
        ],
        "adi-polst",
      );
    }
    if (found) {
      throw new FromBundleSafetyError(
        `[adi-polst] Safety-blocked projection: multiple adi-enclosedPrecondition-extension entries on ${resourceType}[${entryIndex}].${path}`,
        [
          {
            kind: "safety-extension",
            resourceType,
            entryIndex,
            path: `${path}[${i}]`,
            url: PACIO_ENCLOSED_PRECONDITION_EXT,
            reason: "adi-polst carries at most one adi-enclosedPrecondition-extension per preference/goal",
          },
        ],
        "adi-polst",
      );
    }
    if (rawText && utf8ByteLength(rawText) > 240) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: `${path}[${i}].valueCodeableConcept.text`,
        reason: "adi-enclosedPrecondition-extension text exceeded 240-byte limit and was truncated",
        summary: truncateUtf8(rawText, 80),
      });
    }
    found = cc;
  }
  return found;
}

function extractAddressText(res: FhirResource): { text?: string; truncated?: boolean } {
  if (!Array.isArray(res.address) || res.address.length === 0) return {};
  const a0 = res.address[0];
  if (!isRecord(a0)) return {};
  const rawText = sanitizeText(a0.text, { stripControlChars: true });
  if (rawText) {
    if (utf8ByteLength(rawText) <= 80) return { text: rawText };
    return { text: truncateUtf8(rawText, 80).trim() || undefined, truncated: true };
  }
  const lines = Array.isArray(a0.line)
    ? a0.line.map((l) => sanitizeText(l, { stripControlChars: true })).filter((x): x is string => Boolean(x))
    : [];
  const city = sanitizeText(a0.city, { stripControlChars: true });
  const state = sanitizeText(a0.state, { stripControlChars: true });
  const postal = sanitizeText(a0.postalCode, { stripControlChars: true });

  const cityState = [city, state].filter(Boolean).join(", ");
  const fullParts = [...lines, cityState, postal].filter(Boolean);
  const full = fullParts.join(", ");
  if (full && utf8ByteLength(full) <= 80) {
    return { text: full };
  }
  if (cityState && utf8ByteLength(cityState) <= 80) {
    return { text: cityState, truncated: lines.length > 0 || Boolean(postal) };
  }
  if (full) {
    return { text: truncateUtf8(full, 80).trim() || undefined, truncated: true };
  }
  return {};
}

function extractPersonDisplayName(res: FhirResource, maxBytes = 96): string | undefined {
  if (!Array.isArray(res.name) || res.name.length === 0) return undefined;
  const n0 = res.name[0];
  if (!isRecord(n0)) return undefined;
  const text = sanitizeText(n0.text, { maxBytes, stripControlChars: true });
  // Prefer natural "Given Family" over inverted "Family, Given" when both structured and text exist
  const prefix = Array.isArray(n0.prefix)
    ? n0.prefix.map((p) => sanitizeText(p, { stripControlChars: true })).filter(Boolean)
    : [];
  const given = Array.isArray(n0.given)
    ? n0.given.map((g) => sanitizeText(g, { stripControlChars: true })).filter(Boolean)
    : [];
  const family = sanitizeText(n0.family, { stripControlChars: true });
  const suffix = Array.isArray(n0.suffix)
    ? n0.suffix.map((s) => sanitizeText(s, { stripControlChars: true })).filter(Boolean)
    : [];
  if (text && !family && given.length === 0) {
    return text;
  }
  const assembled = [...prefix, ...given, ...(family ? [family] : []), ...suffix].join(" ").trim();
  if (assembled) {
    return sanitizeText(assembled, { maxBytes, stripControlChars: true });
  }
  return text;
}

function extractIdentifierStrict(raw: unknown): Shc2AdiPolstIdentifier | undefined {
  if (!isRecord(raw)) return undefined;
  const system = sanitizeText(raw.system, { maxBytes: 128, stripControlChars: true });
  const value = sanitizeText(raw.value, { maxBytes: 128, stripControlChars: true });
  if (!system || !value) return undefined;
  return { system, value };
}

function summarizeCc(cc: Shc2AdiPolstCodeableConcept): string {
  return (
    cc.text ??
    cc.coding?.[0]?.display ??
    cc.coding?.[0]?.code ??
    cc.coding?.[0]?.system ??
    "Custom"
  );
}

/**
 * Returns 0 if `bundle` does not match PACIO ADI / National POLST Advance Directive content,
 * or 1..100 match confidence without relying solely on `meta.profile`.
 */
export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let hasAdiComp = false;
  let hasIpsComp = false;
  let hasAdiConsent = false;
  let polstOrders = 0;
  let prefObs = 0;
  let personalGoals = 0;
  let proxies = 0;
  let otherResources = 0;

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition") {
      if (isAdiComposition(res)) hasAdiComp = true;
      else if (hasCoding(res.type, ["60591-5"])) hasIpsComp = true;
      else otherResources++;
    } else if (e.resourceType === "Consent") {
      if (isAdiConsent(res) && isResourceSubjectValid(res, refMap, scope)) hasAdiConsent = true;
      else otherResources++;
    } else if (e.resourceType === "ServiceRequest") {
      if (isPolstServiceRequest(res) && isResourceSubjectValid(res, refMap, scope)) polstOrders++;
      else otherResources++;
    } else if (e.resourceType === "Observation") {
      if (isAdiPreferenceObservation(res) && isResourceSubjectValid(res, refMap, scope)) prefObs++;
      else otherResources++;
    } else if (e.resourceType === "Goal") {
      if (isAdiPersonalGoal(res) && isResourceSubjectValid(res, refMap, scope)) personalGoals++;
      else otherResources++;
    } else if (e.resourceType === "RelatedPerson") {
      if (isHealthcareAgentRelatedPerson(res)) proxies++;
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Practitioner" &&
      e.resourceType !== "Provenance"
    ) {
      otherResources++;
    }
  }

  const clinicalSignals = polstOrders + prefObs + personalGoals + proxies;
  if (!hasAdiComp && !hasAdiConsent && clinicalSignals === 0) {
    return 0;
  }
  if (hasIpsComp && !hasAdiComp) {
    return hasAdiConsent || clinicalSignals > 0 ? 15 : 0;
  }
  if (declaresClosedAdiProfile(bundle) && otherResources === 0 && hasAdiComp && hasAdiConsent) {
    return 100;
  }
  if (hasAdiComp && (hasAdiConsent || clinicalSignals > 0)) {
    return otherResources === 0 ? 95 : 88;
  }
  if (hasAdiConsent && clinicalSignals > 0) {
    return otherResources === 0 ? 90 : 80;
  }
  if (polstOrders >= 2) {
    return otherResources === 0 ? 85 : 75;
  }
  if (hasAdiConsent || clinicalSignals > 0) {
    return 60;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Audit (matches codecs/adi-polst/profiles/input/fsh/* & json.rs)
// ---------------------------------------------------------------------------
const STRICT_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  Composition: new Set([
    "resourceType",
    "id",
    "meta",
    "extension",
    "status",
    "type",
    "category",
    "subject",
    "date",
    "author",
    "title",
    "attester",
    "section",
  ]),
  Patient: new Set(["resourceType", "id", "meta", "identifier", "name", "gender", "birthDate", "address"]),
  RelatedPerson: new Set([
    "resourceType",
    "id",
    "meta",
    "text",
    "active",
    "patient",
    "relationship",
    "name",
    "telecom",
  ]),
  Consent: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "scope",
    "category",
    "patient",
    "dateTime",
    "performer",
    "policyRule",
    "provision",
  ]),
  ServiceRequest: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "intent",
    "category",
    "doNotPerform",
    "code",
    "orderDetail",
    "subject",
    "authoredOn",
    "requester",
    "note",
  ]),
  Observation: new Set([
    "resourceType",
    "id",
    "meta",
    "text",
    "extension",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "valueCodeableConcept",
    "valueString",
  ]),
  Goal: new Set([
    "resourceType",
    "id",
    "meta",
    "text",
    "lifecycleStatus",
    "category",
    "description",
    "subject",
    "expressedBy",
  ]),
  Practitioner: new Set([
    "resourceType",
    "id",
    "meta",
    "identifier",
    "name",
    "telecom",
    "qualification",
  ]),
  Provenance: new Set([
    "resourceType",
    "id",
    "meta",
    "target",
    "recorded",
    "activity",
    "agent",
    "signature",
  ]),
};

function auditStrictClosedAdiProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "document") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "document" in closed SHC2 ADI/POLST profile)`,
    });
  }

  const allowedBundleKeys = new Set([
    "resourceType",
    "id",
    "meta",
    "identifier",
    "type",
    "timestamp",
    "entry",
  ]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 ADI/POLST profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 ADI/POLST profile`,
        });
      }
    }
  }
  if (bundle.identifier !== undefined && !extractIdentifierStrict(bundle.identifier)) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "identifier",
      reason: "Bundle.identifier requires both system and value (bdl-9) in closed SHC2 ADI/POLST profile",
    });
  }
  if (bundle.timestamp !== undefined && !isValidFhirInstant(bundle.timestamp)) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "timestamp",
      reason: "Bundle.timestamp is not a valid FHIR R4 instant in closed SHC2 ADI/POLST profile",
    });
  }

  const rawEntries = Array.isArray(bundle.entry) ? bundle.entry : [];
  if (rawEntries.length < 4 || rawEntries.length > 21) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: `Bundle.entry count ${rawEntries.length} is outside closed SHC2 ADI/POLST bounds (4..=21)`,
    });
  }
  if (refMap.entries[0]?.resourceType !== "Composition") {
    clinicalUnmapped.push({
      entryIndex: 0,
      resourceType: "Bundle",
      path: "entry[0]",
      reason: "Bundle.entry[0] must be Composition in closed SHC2 ADI/POLST profile",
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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 ADI/POLST profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 ADI/POLST profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 ADI/POLST profile`,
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
          reason: `Unresolved reference "${node.reference}" in closed SHC2 ADI/POLST profile`,
        });
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Forbidden ${k} at ${resourceType}.${childPath} in closed SHC2 ADI/POLST profile`,
        });
        continue;
      }
      if (k === "extension") {
        const expectedExtUrl =
          resourceType === "Composition" && path === ""
            ? PACIO_REVOKE_STATUS_EXT
            : resourceType === "Observation" && path === ""
              ? PACIO_ENCLOSED_PRECONDITION_EXT
              : resourceType === "Goal" && path === "description"
                ? PACIO_ENCLOSED_PRECONDITION_EXT
                : undefined;
        const okExt =
          expectedExtUrl !== undefined &&
          Array.isArray(v) &&
          v.length === 1 &&
          isRecord(v[0]) &&
          v[0].url === expectedExtUrl;
        if (!okExt) {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: childPath,
            reason: `Forbidden extension at ${resourceType}.${childPath} in closed SHC2 ADI/POLST profile`,
          });
          continue;
        }
        walkNode(v, entryIndex, resourceType, childPath);
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Forbidden primitive extension at ${resourceType}.${childPath} in closed SHC2 ADI/POLST profile`,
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
        reason: "Contained resources are forbidden in closed SHC2 ADI/POLST profile",
      });
    }
    const allowed = STRICT_ALLOWED_FIELDS[e.resourceType];
    if (allowed) {
      for (const k of Object.keys(res)) {
        if (!allowed.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 ADI/POLST profile`,
          });
        }
      }
    }
      if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported ${e.resourceType}.meta.${mk} field in closed SHC2 ADI/POLST profile`,
          });
        }
      }
    }
    if (e.resourceType === "Consent") {
      if (!isRecord(res.policyRule) || typeof res.policyRule.text !== "string" || !res.policyRule.text.trim()) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Consent",
          path: "policyRule",
          reason: "Consent.policyRule.text is required (FHIR R4 ppc-1) in closed SHC2 ADI/POLST profile",
        });
      }
    }
    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

function logUnexpectedExtensions(
  res: FhirResource,
  entryIndex: number,
  allowedUrls: ReadonlySet<string>,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (!Array.isArray(res.extension)) return;
  const rt = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  for (const ext of res.extension) {
    if (!isRecord(ext) || typeof ext.url !== "string") continue;
    if (allowedUrls.has(ext.url) || ext.url === "http://hl7.org/fhir/StructureDefinition/narrativeLink") {
      continue;
    }
    const valSummary =
      (isRecord(ext.valueCodeableConcept) ? codeableConceptLabel(ext.valueCodeableConcept) : undefined) ??
      (typeof ext.valueString === "string" ? ext.valueString : undefined) ??
      (isRecord(ext.valueReference) && typeof ext.valueReference.reference === "string"
        ? ext.valueReference.reference
        : undefined);
    clinicalUnmapped.push({
      entryIndex,
      resourceType: rt,
      path: "extension",
      reason: `Extension ${ext.url} is not carried by adi-polst compact model`,
      ...(valSummary ? { summary: truncateUtf8(valSummary, 140) } : {}),
    });
  }
}

interface ExtractedProxy {
  entryIndex: number;
  name: string;
  relationship: Shc2AdiPolstCodeableConcept;
  scopeRole: Shc2AdiPolstCodeableConcept;
  scopeLabel: string;
  telecom: Shc2AdiPolstProxyTelecom[];
}

interface ExtractedOrderSlot {
  entryIndex: number;
  slot: "cpr" | "interv" | "intub" | "nutr" | "iv" | "abx" | "xfer";
  intent: OrderIntent;
  category: [Shc2AdiPolstCodeableConcept];
  code: Shc2AdiPolstCodeableConcept;
  doNotPerform?: boolean;
  orderDetail?: [Shc2AdiPolstCodeableConcept];
  note?: [{ text: string }];
  narrativeItem: string;
  authoredOn?: string;
}

interface ExtractedPrefObs {
  entryIndex: number;
  slot: "organ" | "autopsy" | "location" | "religious";
  code: Shc2AdiPolstCodeableConcept;
  valueCodeableConcept?: Shc2AdiPolstCodeableConcept;
  valueString?: string;
  precondition?: Shc2AdiPolstCodeableConcept;
  narrativeItem: string;
  effectiveDate?: string;
}

interface ExtractedPractitioner {
  entryIndex: number;
  npi?: string;
  name?: string;
  phone?: string;
  qualification?: Shc2AdiPolstCodeableConcept;
}

function classifyBuiltinDocumentType(
  comp: FhirResource | undefined,
  hasOrders: boolean,
  hasNonOrderContent: boolean,
): { type: Shc2AdiPolstCodeableConcept; title: string; isPolst: boolean; isAd: boolean; customType?: Shc2AdiPolstCodeableConcept } {
  if (comp && isRecord(comp.type)) {
    const cc = extractCodeableConcept(comp.type, ADI_CC_OPTS);
    const title = sanitizeText(comp.title, { maxBytes: 240, stripControlChars: true });
    if (cc) {
      const hasPolst = hasSystemCode(cc, LOINC, "100821-8");
      const hasAd = hasSystemCode(cc, LOINC, "42348-3");
      if (cc.coding?.length === 1 && !cc.text && hasPolst && (!title || title === "Portable Medical Orders (POLST)")) {
        return {
          type: {
            coding: [
              {
                system: LOINC,
                code: "100821-8",
                display: "National POLST form: portable medical order panel",
              },
            ],
          },
          title: "Portable Medical Orders (POLST)",
          isPolst: true,
          isAd: false,
        };
      }
      if (cc.coding?.length === 1 && !cc.text && hasAd && (!title || title === "Advance Healthcare Directive")) {
        return {
          type: {
            coding: [{ system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" }],
          },
          title: "Advance Healthcare Directive",
          isPolst: false,
          isAd: true,
        };
      }
      if (
        cc.coding?.length === 2 &&
        hasPolst &&
        hasAd &&
        (!cc.text || cc.text === "Advance Directive and Portable Medical Orders (POLST)") &&
        (!title || title === "Advance Healthcare Directive and Portable Medical Orders (POLST)")
      ) {
        return {
          type: {
            coding: [
              {
                system: LOINC,
                code: "100821-8",
                display: "National POLST form: portable medical order panel",
              },
              { system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" },
            ],
            text: "Advance Directive and Portable Medical Orders (POLST)",
          },
          title: "Advance Healthcare Directive and Portable Medical Orders (POLST)",
          isPolst: true,
          isAd: true,
        };
      }
      return {
        type: cc,
        title: title ?? summarizeCc(cc),
        isPolst: hasPolst,
        isAd: hasAd,
        customType: cc,
      };
    }
  }

  if (hasOrders && hasNonOrderContent) {
    return {
      type: {
        coding: [
          {
            system: LOINC,
            code: "100821-8",
            display: "National POLST form: portable medical order panel",
          },
          { system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" },
        ],
        text: "Advance Directive and Portable Medical Orders (POLST)",
      },
      title: "Advance Healthcare Directive and Portable Medical Orders (POLST)",
      isPolst: true,
      isAd: true,
    };
  }
  if (hasOrders) {
    return {
      type: {
        coding: [
          {
            system: LOINC,
            code: "100821-8",
            display: "National POLST form: portable medical order panel",
          },
        ],
      },
      title: "Portable Medical Orders (POLST)",
      isPolst: true,
      isAd: false,
    };
  }
  return {
    type: {
      coding: [{ system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" }],
    },
    title: "Advance Healthcare Directive",
    isPolst: false,
    isAd: true,
  };
}

function normalizeProxyRelationship(raw: unknown): Shc2AdiPolstCodeableConcept {
  const cc = extractCodeableConcept(raw, ADI_CC_OPTS);
  if (!cc) {
    return { coding: [{ system: V3_NULL, code: "OTH", display: "other" }] };
  }
  if (cc.coding?.length === 1 && !cc.text) {
    const c0 = cc.coding[0]!;
    if (c0.code && c0.code in BUILTIN_REL_DISPLAY) {
      const def = BUILTIN_REL_DISPLAY[c0.code]!;
      if (
        (!c0.system || c0.system === def.system) &&
        (!c0.display || c0.display === def.display)
      ) {
        return { coding: [{ system: def.system, code: c0.code, display: def.display }] };
      }
    }
  }
  return cc;
}

function normalizeProxyScope(
  rawRole: unknown,
): { role: Shc2AdiPolstCodeableConcept; label: string } {
  const defaultRole: Shc2AdiPolstCodeableConcept = {
    coding: [{ system: V3_ROLE, code: "HPOWATT", display: "healthcare power of attorney" }],
    text: "Full healthcare authority",
  };
  const cc = extractCodeableConcept(rawRole, ADI_CC_OPTS);
  if (!cc) {
    return { role: defaultRole, label: "Full healthcare authority" };
  }
  if (
    cc.coding?.length === 1 &&
    cc.coding[0]!.system === V3_ROLE &&
    cc.coding[0]!.code === "HPOWATT" &&
    cc.text &&
    BUILTIN_SCOPE_TEXTS.has(cc.text)
  ) {
    return {
      role: {
        coding: [{ system: V3_ROLE, code: "HPOWATT", display: "healthcare power of attorney" }],
        text: cc.text,
      },
      label: cc.text,
    };
  }
  return { role: cc, label: summarizeCc(cc) };
}

function normalizeDetailOrder(
  res: FhirResource,
  slot: "intub" | "nutr" | "iv" | "abx" | "xfer",
  strict: boolean,
): {
  category: [Shc2AdiPolstCodeableConcept];
  code: Shc2AdiPolstCodeableConcept;
  doNotPerform?: boolean;
  orderDetail?: [Shc2AdiPolstCodeableConcept];
  narrativeItem: string;
  error?: string;
} {
  const configs: Record<
    "intub" | "nutr" | "iv" | "abx" | "xfer",
    {
      label: string;
      sctCode: string;
      sctDisplay: string;
      extraCat?: { code: string; display: string };
      keywords: Array<{ kw: string; dnp: boolean; label: string }>;
    }
  > = {
    intub: {
      label: "Intubation",
      sctCode: "112798008",
      sctDisplay: "Insertion of endotracheal tube",
      keywords: [
        { kw: "allowed", dnp: false, label: "Allowed" },
        { kw: "trial-only", dnp: false, label: "Trial only" },
        { kw: "do-not-intubate", dnp: true, label: "Do not intubate" },
      ],
    },
    nutr: {
      label: "Artificial nutrition",
      sctCode: "229912004",
      sctDisplay: "Enteral feeding",
      extraCat: { code: "100825-9", display: "Medically assisted nutrition orders" },
      keywords: [
        { kw: "long-term", dnp: false, label: "Long-term" },
        { kw: "trial-only", dnp: false, label: "Trial only" },
        { kw: "none", dnp: true, label: "None" },
      ],
    },
    iv: {
      label: "IV fluids",
      sctCode: "281800008",
      sctDisplay: "Intravenous fluid replacement",
      keywords: [
        { kw: "allowed", dnp: false, label: "Allowed" },
        { kw: "comfort-only", dnp: false, label: "Comfort only" },
        { kw: "none", dnp: true, label: "None" },
      ],
    },
    abx: {
      label: "Antibiotics",
      sctCode: "281789004",
      sctDisplay: "Antibiotic therapy",
      keywords: [
        { kw: "full", dnp: false, label: "Full" },
        { kw: "comfort-only", dnp: false, label: "Comfort only" },
        { kw: "none", dnp: true, label: "None" },
      ],
    },
    xfer: {
      label: "Hospital transfer",
      sctCode: "19712007",
      sctDisplay: "Patient transfer, to another health care facility",
      keywords: [
        { kw: "transfer-if-needed", dnp: false, label: "Transfer if needed" },
        { kw: "comfort-only-transfer", dnp: false, label: "Comfort-only transfer" },
        { kw: "do-not-transfer", dnp: true, label: "Do not transfer" },
      ],
    },
  };

  const cfg = configs[slot];
  const catCodings = [
    { system: LOINC, code: "93037-0", display: "Portable Medical Order Form" },
    ...(cfg.extraCat ? [{ system: LOINC, code: cfg.extraCat.code, display: cfg.extraCat.display }] : []),
  ];
  const category: [Shc2AdiPolstCodeableConcept] = [{ coding: catCodings }];

  const odArr = Array.isArray(res.orderDetail) ? res.orderDetail : [];
  if (odArr.length === 0 || (strict && odArr.length !== 1)) {
    return {
      category,
      code: { coding: [{ system: SCT, code: cfg.sctCode, display: cfg.sctDisplay }] },
      narrativeItem: "",
      error: `${cfg.label} ServiceRequest requires orderDetail[0]`,
    };
  }
  const odCc = extractCodeableConcept(odArr[0], ADI_CC_OPTS);
  if (!odCc) {
    return {
      category,
      code: { coding: [{ system: SCT, code: cfg.sctCode, display: cfg.sctDisplay }] },
      narrativeItem: "",
      error: `${cfg.label} ServiceRequest has empty orderDetail[0]`,
    };
  }

  const dnpOpt = typeof res.doNotPerform === "boolean" ? res.doNotPerform : undefined;
  if (dnpOpt !== undefined) {
    const matched =
      !odCc.coding?.length && odCc.text
        ? cfg.keywords.find((k) => k.kw === odCc.text && k.dnp === dnpOpt)
        : undefined;
    if (matched) {
      return {
        category,
        code: {
          coding: [{ system: SCT, code: cfg.sctCode, display: cfg.sctDisplay }],
          text: `${cfg.label}: ${matched.label}`,
        },
        doNotPerform: matched.dnp,
        orderDetail: [{ text: matched.kw }],
        narrativeItem: `${cfg.label}: ${matched.label}`,
      };
    }
    if (strict) {
      return {
        category,
        code: { coding: [{ system: SCT, code: cfg.sctCode, display: cfg.sctDisplay }] },
        narrativeItem: "",
        error: `${cfg.label} ServiceRequest.doNotPerform does not match built-in orderDetail`,
      };
    }
  }

  return {
    category,
    code: {
      coding: [{ system: SCT, code: cfg.sctCode, display: cfg.sctDisplay }],
      text: `${cfg.label}: ${summarizeCc(odCc)}`,
    },
    orderDetail: [odCc],
    narrativeItem: `${cfg.label}: ${summarizeCc(odCc)}`,
  };
}

export function fromBundle(
  bundle: unknown,
  opts?: AdiPolstFromBundleOptions,
): FromBundleResult<Shc2AdiPolstCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  // Stage 1 fail-closed safety gate: reject any unrepresented modifierExtension or safety-critical extension.
  // adi-document-revoke-status (on Composition) and adi-enclosedPrecondition-extension (on mapped Observation / Goal.description)
  // are natively carried in the closed profile and further validated below.
  checkSafetyExtensions(bundle, {
    codecName: "adi-polst",
    supportedExtensionUrls: [PACIO_REVOKE_STATUS_EXT, PACIO_ENCLOSED_PRECONDITION_EXT],
  });

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedAdiProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  // Verify safety-critical PACIO extensions do not appear in unrepresentable locations (fail closed).
  for (const e of refMap.entries) {
    const res = e.resource;
    const rt = e.resourceType;
    if (rt !== "Composition" && Array.isArray(res.extension)) {
      for (let i = 0; i < res.extension.length; i++) {
        const ext = res.extension[i];
        if (isRecord(ext) && ext.url === PACIO_REVOKE_STATUS_EXT) {
          throw new FromBundleSafetyError(
            `[adi-polst] Safety-blocked projection: adi-document-revoke-status on unsupported resource ${rt}[${e.entryIndex}]`,
            [
              {
                kind: "safety-extension",
                resourceType: rt,
                entryIndex: e.entryIndex,
                path: `extension[${i}]`,
                url: PACIO_REVOKE_STATUS_EXT,
                reason: "adi-document-revoke-status is only supported on Composition",
              },
            ],
            "adi-polst",
          );
        }
      }
    }
    if (rt !== "Observation" && Array.isArray(res.extension)) {
      for (let i = 0; i < res.extension.length; i++) {
        const ext = res.extension[i];
        if (isRecord(ext) && ext.url === PACIO_ENCLOSED_PRECONDITION_EXT) {
          throw new FromBundleSafetyError(
            `[adi-polst] Safety-blocked projection: adi-enclosedPrecondition-extension on unsupported resource ${rt}[${e.entryIndex}]`,
            [
              {
                kind: "safety-extension",
                resourceType: rt,
                entryIndex: e.entryIndex,
                path: `extension[${i}]`,
                url: PACIO_ENCLOSED_PRECONDITION_EXT,
                reason: "adi-enclosedPrecondition-extension is only supported on Preference Observation or Goal.description",
              },
            ],
            "adi-polst",
          );
        }
      }
    }
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();

  // 0. Bundle-level metadata
  const bundleIdentifier = extractIdentifierStrict(bundle.identifier);
  const bundleTimestamp = isValidFhirInstant(bundle.timestamp) ? bundle.timestamp : undefined;
  recordStructuralMeta(bundle, undefined, structuralIgnored);

  // 1. Patient (required by adi-polst)
  const patEntry = scope.primaryPatient;
  if (!patEntry) {
    throw new Error("Bundle is missing a Patient resource required by adi-polst");
  }
  const patRes = patEntry.resource;
  checkResourceNarrative(patRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(patRes, patEntry.entryIndex, structuralIgnored);
  checkPatientSafetyFields(patRes, patEntry.entryIndex, "adi-polst", clinicalUnmapped);
  logUnexpectedExtensions(patRes, patEntry.entryIndex, new Set(), clinicalUnmapped);

  const hn = extractHumanName(patRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
  if (!hn.family || !hn.given || hn.given.length === 0) {
    throw new Error("Patient must have both family and given name(s) for adi-polst");
  }
  const birthDate = extractAdiDate(patRes.birthDate);
  if (!birthDate) {
    throw new Error("Patient must have a valid YYYY-MM-DD birthDate (1900..2155) for adi-polst");
  }
  const gender =
    typeof patRes.gender === "string" && VALID_GENDERS.has(patRes.gender as AdministrativeGender)
      ? (patRes.gender as AdministrativeGender)
      : undefined;
  if (patRes.gender !== undefined && !gender) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "gender",
      reason: `Unsupported Patient.gender "${String(patRes.gender)}"`,
    });
  }
  const addrInfo = extractAddressText(patRes);
  if (addrInfo.truncated) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "address",
      reason: "Patient.address condensed/truncated to fit adi-polst 80-byte address.text limit",
    });
  }
  if (Array.isArray(patRes.address) && patRes.address.length > 1) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "address",
      reason: `Patient has ${patRes.address.length} addresses; adi-polst carries only the first`,
    });
  }
  if (Array.isArray(patRes.contact) && patRes.contact.length > 0) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "contact",
      reason: "Patient.contact emergency contacts are not carried by adi-polst closed Patient profile",
    });
  }
  if (Array.isArray(patRes.telecom) && patRes.telecom.length > 0) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "telecom",
      reason: "Patient.telecom contact points are not carried by adi-polst closed Patient profile",
    });
  }
  let patientIdentifier: Shc2AdiPolstIdentifier | undefined;
  if (Array.isArray(patRes.identifier) && patRes.identifier.length > 0) {
    for (const rawId of patRes.identifier) {
      const parsedId = extractIdentifierStrict(rawId);
      if (parsedId) {
        patientIdentifier = parsedId;
        break;
      }
    }
    if (strict && patRes.identifier.length > 1) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier",
        reason: `Patient has ${patRes.identifier.length} identifiers; closed SHC2 ADI/POLST profile allows exactly 1`,
      });
    } else if (patRes.identifier.length > 1) {
      structuralIgnored.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier",
        reason: `Additional Patient identifiers omitted (${patRes.identifier.length} present; adi-polst carries the primary identifier)`,
      });
    }
  }
  const effectivePatientIdentifier =
    patientIdentifier ?? computeDefaultPatientIdentifier(hn.family, hn.given, birthDate);
  mappedEntries.add(patEntry.entryIndex);

  // 2. Composition (optional on upstream collection bundles; required as entry[0] in strict mode)
  const compEntries = refMap.entries.filter((e) => e.resourceType === "Composition");
  const primaryCompEntry = compEntries[0];
  let revokeStatus: AdiRevokeStatus | undefined;
  if (primaryCompEntry) {
    const compRes = primaryCompEntry.resource;
    const compSubOk = checkResourceSubject(compRes, primaryCompEntry.entryIndex, refMap, scope, clinicalUnmapped);
    const compStatusOk = checkExactStatus(compRes, primaryCompEntry.entryIndex, "status", "final", "adi-polst", clinicalUnmapped);
    if (compSubOk && compStatusOk) {
      mappedEntries.add(primaryCompEntry.entryIndex);
      checkResourceNarrative(compRes, primaryCompEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(compRes, primaryCompEntry.entryIndex, structuralIgnored);
      if (Array.isArray(compRes.section)) {
        for (let si = 0; si < compRes.section.length; si++) {
          const sec = compRes.section[si];
          if (isRecord(sec)) {
            checkNarrativeObject(
              sec.text,
              "Composition",
              primaryCompEntry.entryIndex,
              `section[${si}].text`,
              clinicalUnmapped,
              structuralIgnored,
            );
          }
        }
      }
      logUnexpectedExtensions(
        compRes,
        primaryCompEntry.entryIndex,
        new Set([PACIO_JURISDICTION_EXT, PACIO_EFFECTIVE_DATE_EXT, PACIO_REVOKE_STATUS_EXT]),
        clinicalUnmapped,
      );
      if (Array.isArray(compRes.extension)) {
        for (let ei = 0; ei < compRes.extension.length; ei++) {
          const ext = compRes.extension[ei];
          if (!isRecord(ext) || ext.url !== PACIO_REVOKE_STATUS_EXT) continue;
          const vc = typeof ext.valueCode === "string" ? ext.valueCode.trim() : "";
          if (!VALID_REVOKE_STATUSES.has(vc as AdiRevokeStatus)) {
            throw new FromBundleSafetyError(
              `[adi-polst] Safety-blocked projection: unrecognized adi-document-revoke-status "${vc || "missing"}" on Composition[${primaryCompEntry.entryIndex}]`,
              [
                {
                  kind: "safety-extension",
                  resourceType: "Composition",
                  entryIndex: primaryCompEntry.entryIndex,
                  path: `extension[${ei}].valueCode`,
                  url: PACIO_REVOKE_STATUS_EXT,
                  reason: `Unsupported adi-document-revoke-status value "${vc || "missing"}"`,
                },
              ],
              "adi-polst",
            );
          }
          revokeStatus = vc as AdiRevokeStatus;
        }
      }
      if (compRes.custodian !== undefined) {
        clinicalUnmapped.push({
          entryIndex: primaryCompEntry.entryIndex,
          resourceType: "Composition",
          path: "custodian",
          reason: "Composition.custodian organization reference is not carried by adi-polst compact model",
        });
      }
      if (compRes.relatesTo !== undefined) {
        clinicalUnmapped.push({
          entryIndex: primaryCompEntry.entryIndex,
          resourceType: "Composition",
          path: "relatesTo",
          reason: "Composition.relatesTo document linkage is not carried by adi-polst compact model",
        });
      }
    } else {
      skippedEntries.add(primaryCompEntry.entryIndex);
    }
    for (const extra of compEntries.slice(1)) {
      skippedEntries.add(extra.entryIndex);
      clinicalUnmapped.push({
        entryIndex: extra.entryIndex,
        resourceType: "Composition",
        reason: "Additional Composition entry ignored (adi-polst carries a single Composition)",
        summary: summarizeResource(extra.resource),
      });
    }
  }

  // 3. Consent (primary ADI/POLST legal authority)
  const consentEntries = refMap.entries.filter((e) => e.resourceType === "Consent");
  let primaryConsentEntry: IndexedBundleEntry | undefined;
  for (const ce of consentEntries) {
    if (!isAdiConsent(ce.resource)) {
      skippedEntries.add(ce.entryIndex);
      clinicalUnmapped.push({
        entryIndex: ce.entryIndex,
        resourceType: "Consent",
        reason: "Non-advance-directive Consent resource is not supported by adi-polst",
        summary: summarizeResource(ce.resource),
      });
      continue;
    }
    const subOk = checkResourceSubject(ce.resource, ce.entryIndex, refMap, scope, clinicalUnmapped);
    const statOk = checkExactStatus(ce.resource, ce.entryIndex, "status", "active", "adi-polst", clinicalUnmapped);
    if (!subOk || !statOk) {
      skippedEntries.add(ce.entryIndex);
      continue;
    }
    if (!primaryConsentEntry) {
      primaryConsentEntry = ce;
      mappedEntries.add(ce.entryIndex);
      checkResourceNarrative(ce.resource, ce.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(ce.resource, ce.entryIndex, structuralIgnored);
      logUnexpectedExtensions(ce.resource, ce.entryIndex, new Set(), clinicalUnmapped);
    } else {
      skippedEntries.add(ce.entryIndex);
      clinicalUnmapped.push({
        entryIndex: ce.entryIndex,
        resourceType: "Consent",
        reason: "Additional Consent entry ignored (adi-polst carries a single Consent)",
        summary: summarizeResource(ce.resource),
      });
    }
  }

  // Determine effectiveDate, reviewDate, and jurisdiction
  let compExtJurisdiction: string | undefined;
  let compExtEffDate: string | undefined;
  if (primaryCompEntry && Array.isArray(primaryCompEntry.resource.extension)) {
    for (const ext of primaryCompEntry.resource.extension) {
      if (!isRecord(ext)) continue;
      if (ext.url === PACIO_JURISDICTION_EXT && isRecord(ext.valueCodeableConcept)) {
        const jCode =
          extractCodeableConcept(ext.valueCodeableConcept, ADI_CC_OPTS)?.coding?.[0]?.code ??
          codeableConceptLabel(ext.valueCodeableConcept);
        if (jCode && utf8ByteLength(jCode) <= 16) {
          compExtJurisdiction = jCode;
        }
      } else if (ext.url === PACIO_EFFECTIVE_DATE_EXT && isRecord(ext.valuePeriod)) {
        compExtEffDate = extractAdiDate(ext.valuePeriod.start);
      }
    }
  }

  const consentDate = primaryConsentEntry ? extractAdiDate(primaryConsentEntry.resource.dateTime) : undefined;
  const compDate = primaryCompEntry ? extractAdiDate(primaryCompEntry.resource.date) : undefined;
  const firstSrDate = refMap.entries
    .filter((e) => e.resourceType === "ServiceRequest")
    .map((e) => extractAdiDate(e.resource.authoredOn))
    .find(Boolean);
  const firstObsDate = refMap.entries
    .filter((e) => e.resourceType === "Observation")
    .map((e) => extractAdiDate(e.resource.effectiveDateTime))
    .find(Boolean);
  const bdlTsDate = extractAdiDate(bundle.timestamp);

  const effectiveDate =
    consentDate ?? compExtEffDate ?? compDate ?? firstSrDate ?? firstObsDate ?? bdlTsDate;
  if (!effectiveDate) {
    throw new Error(
      "Bundle lacks a valid YYYY-MM-DD effectiveDate (Consent.dateTime, Composition.date, order authoredOn, or observation effectiveDateTime)",
    );
  }
  if (compDate && compDate !== effectiveDate) {
    clinicalUnmapped.push({
      entryIndex: primaryCompEntry?.entryIndex,
      resourceType: "Composition",
      path: "date",
      reason: `Composition.date (${compDate}) differs from effectiveDate (${effectiveDate}); adi-polst stores a single document effectiveDate`,
    });
  }

  let reviewDate: string | undefined;
  let jurisdiction: string | undefined;
  let consentHasPerformer = false;
  const consentProxyRefs: Array<{ entry: IndexedBundleEntry; roleRaw: unknown }> = [];

  if (primaryConsentEntry) {
    const cRes = primaryConsentEntry.resource;
    if (Array.isArray(cRes.performer) && cRes.performer.length > 0) {
      const pTarget = refMap.resolve(cRes.performer[0], cRes);
      if (pTarget && pTarget.entryIndex === patEntry.entryIndex) {
        consentHasPerformer = true;
      }
    }
    if (isRecord(cRes.policyRule) && typeof cRes.policyRule.text === "string") {
      const prTxt = sanitizeText(cRes.policyRule.text, { stripControlChars: true });
      if (prTxt && prTxt !== UNSPECIFIED_JURISDICTION) {
        if (utf8ByteLength(prTxt) <= 16) {
          jurisdiction = prTxt;
        } else {
          clinicalUnmapped.push({
            entryIndex: primaryConsentEntry.entryIndex,
            resourceType: "Consent",
            path: "policyRule.text",
            reason: `Consent.policyRule.text exceeds adi-polst 16-byte jurisdiction limit (${utf8ByteLength(prTxt)} B)`,
            summary: truncateUtf8(prTxt, 80),
          });
        }
      }
    }
    if (Array.isArray(cRes.policy) && cRes.policy.length > 0) {
      const urls = cRes.policy
        .map((p) => (isRecord(p) ? String(p.uri ?? p.authority ?? "") : ""))
        .filter(Boolean);
      clinicalUnmapped.push({
        entryIndex: primaryConsentEntry.entryIndex,
        resourceType: "Consent",
        path: "policy",
        reason: "Consent.policy statutory URIs are not carried by adi-polst compact model",
        ...(urls.length > 0 ? { summary: truncateUtf8(urls.join("; "), 140) } : {}),
      });
    }
    if (isRecord(cRes.provision)) {
      const prov = cRes.provision;
      if (prov.type !== undefined && prov.type !== "permit") {
        clinicalUnmapped.push({
          entryIndex: primaryConsentEntry.entryIndex,
          resourceType: "Consent",
          path: "provision.type",
          reason: `Consent.provision.type is "${String(prov.type)}" (adi-polst only encodes "permit")`,
        });
      }
      if (isRecord(prov.period)) {
        const pStart = extractAdiDate(prov.period.start);
        if (pStart && pStart !== effectiveDate) {
          clinicalUnmapped.push({
            entryIndex: primaryConsentEntry.entryIndex,
            resourceType: "Consent",
            path: "provision.period.start",
            reason: `Consent.provision.period.start (${pStart}) differs from Consent.dateTime (${effectiveDate})`,
          });
        }
        const pEnd = extractAdiDate(prov.period.end);
        if (pEnd) {
          if (pEnd >= effectiveDate) {
            reviewDate = pEnd;
          } else {
            clinicalUnmapped.push({
              entryIndex: primaryConsentEntry.entryIndex,
              resourceType: "Consent",
              path: "provision.period.end",
              reason: `Consent.provision.period.end (${pEnd}) precedes effectiveDate (${effectiveDate}); omitted`,
            });
          }
        }
      }
      if (Array.isArray(prov.actor)) {
        for (const act of prov.actor) {
          if (!isRecord(act)) continue;
          const target = refMap.resolve(act.reference, cRes);
          if (target && target.resourceType === "RelatedPerson" && target.entryIndex >= 0) {
            consentProxyRefs.push({ entry: target, roleRaw: act.role });
          } else {
            clinicalUnmapped.push({
              entryIndex: primaryConsentEntry.entryIndex,
              resourceType: "Consent",
              path: "provision.actor",
              reason: "Consent.provision.actor does not resolve to a bundled RelatedPerson",
            });
          }
        }
      }
      if (Array.isArray(prov.action) && prov.action.length > 0) {
        const labels = prov.action.map((a) => codeableConceptLabel(a)).filter(Boolean);
        clinicalUnmapped.push({
          entryIndex: primaryConsentEntry.entryIndex,
          resourceType: "Consent",
          path: "provision.action",
          reason: `Consent.provision.action (${prov.action.length} decision scope code(s)) not carried by adi-polst compact model`,
          ...(labels.length > 0 ? { summary: truncateUtf8(labels.join(", "), 140) } : {}),
        });
      }
      if (Array.isArray(prov.purpose) && prov.purpose.length > 0) {
        clinicalUnmapped.push({
          entryIndex: primaryConsentEntry.entryIndex,
          resourceType: "Consent",
          path: "provision.purpose",
          reason: "Consent.provision.purpose not carried by adi-polst compact model",
        });
      }
      if (Array.isArray(prov.provision) && prov.provision.length > 0) {
        clinicalUnmapped.push({
          entryIndex: primaryConsentEntry.entryIndex,
          resourceType: "Consent",
          path: "provision.provision",
          reason: "Nested Consent sub-provisions not carried by adi-polst compact model",
        });
      }
    }
  }

  if (!jurisdiction && compExtJurisdiction) {
    jurisdiction = compExtJurisdiction;
  }

  // 4. Healthcare Proxies (RelatedPerson) in priority order
  const candidateProxies: Array<{ entry: IndexedBundleEntry; roleRaw?: unknown }> = [];
  const seenProxyIdx = new Set<number>();
  for (const item of consentProxyRefs) {
    if (!seenProxyIdx.has(item.entry.entryIndex)) {
      seenProxyIdx.add(item.entry.entryIndex);
      candidateProxies.push(item);
    }
  }
  for (const e of refMap.entries) {
    if (e.resourceType !== "RelatedPerson" || seenProxyIdx.has(e.entryIndex)) continue;
    if (isHealthcareAgentRelatedPerson(e.resource)) {
      seenProxyIdx.add(e.entryIndex);
      candidateProxies.push({ entry: e });
    }
  }

  const proxies: ExtractedProxy[] = [];
  for (const cand of candidateProxies) {
    const rp = cand.entry.resource;
    const subOk = checkResourceSubject(rp, cand.entry.entryIndex, refMap, scope, clinicalUnmapped);
    if (!subOk) {
      skippedEntries.add(cand.entry.entryIndex);
      continue;
    }
    if (rp.active === false) {
      skippedEntries.add(cand.entry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        path: "active",
        reason: "Inactive healthcare proxy (active: false) excluded (adi-polst hardcodes active: true)",
        summary: summarizeResource(rp),
      });
      continue;
    }
    if (strict && rp.active !== true) {
      skippedEntries.add(cand.entry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        path: "active",
        reason: "RelatedPerson.active must be true in closed SHC2 ADI/POLST profile",
        summary: summarizeResource(rp),
      });
      continue;
    }

    const proxyName = extractPersonDisplayName(rp, 96);
    if (!proxyName) {
      skippedEntries.add(cand.entry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        path: "name",
        reason: "Healthcare proxy missing display name; excluded",
        summary: summarizeResource(rp),
      });
      continue;
    }

    // Extract telecoms: primary phone (required by adi-polst!), optional alt phone, optional email
    let phone1: string | undefined;
    let phone2: string | undefined;
    let email: string | undefined;
    let extraTelecoms = 0;

    if (Array.isArray(rp.telecom)) {
      const phones: Array<{ val: string; rank?: number; use?: string }> = [];
      for (const rawT of rp.telecom) {
        if (!isRecord(rawT)) continue;
        const sys = typeof rawT.system === "string" ? rawT.system.trim() : "";
        if (sys === "phone") {
          const val = sanitizeText(rawT.value, { maxBytes: 32, stripControlChars: true });
          if (val) {
            const rank = typeof rawT.rank === "number" ? rawT.rank : undefined;
            const use = typeof rawT.use === "string" ? rawT.use : undefined;
            phones.push({ val, rank, use });
          }
        } else if (sys === "email") {
          const val = sanitizeText(rawT.value, { maxBytes: 96, stripControlChars: true });
          if (val) {
            if (!email) email = val;
            else extraTelecoms++;
          }
        } else if (sys) {
          extraTelecoms++;
        }
      }
      // Respect rank 1/2 if specified
      const r1 = phones.find((p) => p.rank === 1);
      const r2 = phones.find((p) => p.rank === 2);
      const others = phones.filter((p) => p !== r1 && p !== r2);
      const orderedPhones = [...(r1 ? [r1] : []), ...(r2 ? [r2] : []), ...others];
      if (orderedPhones[0]) phone1 = orderedPhones[0].val;
      if (orderedPhones[1]) phone2 = orderedPhones[1].val;
      if (orderedPhones.length > 2) extraTelecoms += orderedPhones.length - 2;
    }

    if (!phone1 && !email) {
      skippedEntries.add(cand.entry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        path: "telecom",
        reason:
          "Healthcare proxy RelatedPerson lacks both phone and email contact points (at least one phone or email is required by adi-polst)",
        summary: proxyName,
      });
      continue;
    }

    if (proxies.length >= 4) {
      skippedEntries.add(cand.entry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        reason: "Additional healthcare proxy exceeds adi-polst maximum of 4 proxies",
        summary: proxyName,
      });
      continue;
    }

    if (extraTelecoms > 0) {
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        path: "telecom",
        reason: `${extraTelecoms} additional contact point(s) omitted (adi-polst carries up to 2 phones and 1 email per proxy)`,
        summary: proxyName,
      });
    }

    // Relationship[1] (non-HPOWATT relationship)
    const rawRels = Array.isArray(rp.relationship) ? rp.relationship : [];
    const nonHpowatt = rawRels.find((r) => isRecord(r) && !hasSystemCode(r, V3_ROLE, "HPOWATT"));
    const relationship = normalizeProxyRelationship(nonHpowatt);

    // Scope from Consent.provision.actor.role (or fallback to relationship[0] text)
    let rawScope = cand.roleRaw;
    if (!rawScope) {
      const hpow = rawRels.find((r) => isRecord(r) && hasSystemCode(r, V3_ROLE, "HPOWATT"));
      if (isRecord(hpow) && typeof hpow.text === "string") {
        const stripped = hpow.text.replace(/^Priority\s+\d+:\s*/i, "").trim();
        if (BUILTIN_SCOPE_TEXTS.has(stripped)) {
          rawScope = {
            coding: [{ system: V3_ROLE, code: "HPOWATT", display: "healthcare power of attorney" }],
            text: stripped,
          };
        }
      }
    }
    const { role: scopeRole, label: scopeLabel } = normalizeProxyScope(rawScope);

    const telecom: Shc2AdiPolstProxyTelecom[] = [
      ...(phone1 ? [{ system: "phone" as const, value: phone1, use: "mobile" as const, rank: 1 as const }] : []),
      ...(phone2 ? [{ system: "phone" as const, value: phone2, use: "home" as const, rank: 2 as const }] : []),
      ...(email ? [{ system: "email" as const, value: email }] : []),
    ];

    mappedEntries.add(cand.entry.entryIndex);
    checkResourceNarrative(rp, cand.entry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(rp, cand.entry.entryIndex, structuralIgnored);
    logUnexpectedExtensions(rp, cand.entry.entryIndex, new Set(), clinicalUnmapped);
    if (rp.address !== undefined) {
      clinicalUnmapped.push({
        entryIndex: cand.entry.entryIndex,
        resourceType: "RelatedPerson",
        path: "address",
        reason: "RelatedPerson.address is not carried by adi-polst closed proxy profile",
        summary: proxyName,
      });
    }

    proxies.push({
      entryIndex: cand.entry.entryIndex,
      name: proxyName,
      relationship,
      scopeRole,
      scopeLabel,
      telecom,
    });
  }

  // 5. Portable Medical Orders (ServiceRequest — 1..7 independent slots; intent: order | directive)
  const orderSlots = new Map<ExtractedOrderSlot["slot"], ExtractedOrderSlot>();
  for (const e of refMap.entries) {
    if (e.resourceType !== "ServiceRequest") continue;
    const sr = e.resource;
    const subOk = checkResourceSubject(sr, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statOk = checkExactStatus(sr, e.entryIndex, "status", "active", "adi-polst", clinicalUnmapped);
    const rawIntent = typeof sr.intent === "string" ? sr.intent.trim() : "";
    const intentOk = VALID_ORDER_INTENTS.has(rawIntent as OrderIntent);
    if (!intentOk) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "ServiceRequest",
        path: "intent",
        reason: `ServiceRequest.intent is "${rawIntent || "missing"}" (adi-polst only accepts "order" or "directive")`,
        summary: summarizeResource(sr),
      });
    }
    if (!subOk || !statOk || !intentOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    const orderIntent = rawIntent as OrderIntent;

    const cats = Array.isArray(sr.category) ? sr.category : [];
    const codeCc = extractCodeableConcept(sr.code, ADI_CC_OPTS);
    if (!codeCc) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "ServiceRequest",
        path: "code",
        reason: "ServiceRequest missing code; excluded",
        summary: summarizeResource(sr),
      });
      continue;
    }

    const authoredOn = extractAdiDate(sr.authoredOn);
    const hasCat = (code: string) => cats.some((c) => hasSystemCode(c, LOINC, code));

    let slot: ExtractedOrderSlot["slot"] | undefined;
    if (hasCat("100822-6")) {
      slot = "cpr";
    } else if (hasCat("100823-4")) {
      slot = "interv";
    } else if (hasSystemCode(codeCc, SCT, "112798008")) {
      slot = "intub";
    } else if (hasCat("100825-9") || hasSystemCode(codeCc, SCT, "229912004")) {
      slot = "nutr";
    } else if (hasCat("100826-7") || hasSystemCode(codeCc, SCT, "281800008")) {
      slot = "iv";
    } else if (hasSystemCode(codeCc, SCT, "281789004")) {
      slot = "abx";
    } else if (hasSystemCode(codeCc, SCT, "19712007")) {
      slot = "xfer";
    } else if (
      hasSystemCode(codeCc, SCT, "304252001") ||
      hasSystemCode(codeCc, SCT, "304253006") ||
      hasSystemCode(codeCc, LOINC, "LA33470-8") ||
      hasSystemCode(codeCc, LOINC, "LA33471-6")
    ) {
      slot = "cpr";
    } else if (
      hasSystemCode(codeCc, LOINC, "LA33473-2") ||
      hasSystemCode(codeCc, LOINC, "LA33474-0") ||
      hasSystemCode(codeCc, LOINC, "LA33475-7") ||
      hasSystemCode(codeCc, SCT, "133918004")
    ) {
      slot = "interv";
    }

    if (!slot) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "ServiceRequest",
        reason: "Unrecognized ServiceRequest is not one of the 7 National POLST / PACIO PMO order slots",
        summary: summarizeResource(sr),
      });
      continue;
    }
    if (orderSlots.has(slot)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "ServiceRequest",
        reason: `Duplicate POLST ${slot} ServiceRequest ignored (adi-polst carries at most one per slot)`,
        summary: summarizeResource(sr),
      });
      continue;
    }

    if (slot === "cpr") {
      const dnpOpt = typeof sr.doNotPerform === "boolean" ? sr.doNotPerform : undefined;
      const isDnrCode = codeCc.coding?.length === 1 && hasSystemCode(codeCc, SCT, "304253006");
      const isAttemptCode = codeCc.coding?.length === 1 && hasSystemCode(codeCc, SCT, "304252001");
      let outCode: Shc2AdiPolstCodeableConcept = codeCc;
      let outDnp: boolean | undefined = dnpOpt;
      let narrativeItem: string;

      if ((dnpOpt === true && isDnrCode) || (dnpOpt === undefined && !strict && isDnrCode)) {
        outCode = {
          coding: [{ system: SCT, code: "304253006", display: "Not for resuscitation" }],
          text: "Do Not Attempt Resuscitation (DNR)",
        };
        outDnp = true;
        narrativeItem = "CPR: Do Not Attempt Resuscitation (DNR)";
      } else if ((dnpOpt === false && isAttemptCode) || (dnpOpt === undefined && !strict && isAttemptCode)) {
        outCode = {
          coding: [{ system: SCT, code: "304252001", display: "For resuscitation" }],
          text: "Attempt Resuscitation / CPR (Full Code)",
        };
        outDnp = false;
        narrativeItem = "CPR: Attempt Resuscitation / CPR (Full Code)";
      } else {
        // Custom CPR code (e.g. PACIO ADI 2.0 PMO LOINC LA33470-8 + doNotPerform: true)
        const CPR_LOINC_DISPLAY: Record<string, string> = {
          "LA33470-8": "Yes CPR",
          "LA33471-6": "No CPR: Do Not Attempt Resuscitation",
        };
        outCode = codeCc.coding
          ? {
              ...codeCc,
              coding: codeCc.coding.map((c) =>
                c.system === LOINC && c.code && !c.display && CPR_LOINC_DISPLAY[c.code]
                  ? { ...c, display: CPR_LOINC_DISPLAY[c.code] }
                  : c,
              ),
            }
          : codeCc;
        outDnp = dnpOpt;
        narrativeItem = `CPR: ${outDnp === true ? "Do Not Perform: " : ""}${summarizeCc(outCode)}`;
      }

      if (sr.note !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "ServiceRequest",
          path: "note",
          reason: "Note on CPR ServiceRequest not carried (adi-polst allows note only on Medical Interventions order)",
        });
      }

      orderSlots.set("cpr", {
        entryIndex: e.entryIndex,
        slot: "cpr",
        intent: orderIntent,
        category: [
          {
            coding: [
              { system: LOINC, code: "93037-0", display: "Portable Medical Order Form" },
              { system: LOINC, code: "100822-6", display: "Cardiopulmonary resuscitation orders" },
            ],
          },
        ],
        code: outCode,
        ...(outDnp !== undefined ? { doNotPerform: outDnp } : {}),
        narrativeItem,
        authoredOn,
      });
    } else if (slot === "interv") {
      if (strict && sr.doNotPerform !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "ServiceRequest",
          path: "doNotPerform",
          reason: "Medical Interventions ServiceRequest must not carry doNotPerform in closed profile",
        });
        continue;
      }
      let outCode: Shc2AdiPolstCodeableConcept = codeCc;
      let narrativeItem: string;

      if (
        hasSystemCode(codeCc, LOINC, "LA33473-2") &&
        (hasSystemCode(codeCc, SCT, "304252001") || !strict) &&
        (!codeCc.text || codeCc.text === "Full treatment")
      ) {
        outCode = {
          coding: [
            { system: LOINC, code: "LA33473-2", display: "Full treatments" },
            { system: SCT, code: "304252001", display: "For resuscitation" },
          ],
          text: "Full treatment",
        };
        narrativeItem = "Medical interventions: Full treatment";
      } else if (
        hasSystemCode(codeCc, LOINC, "LA33474-0") &&
        (!codeCc.text || codeCc.text === "Selective treatment")
      ) {
        outCode = {
          coding: [{ system: LOINC, code: "LA33474-0", display: "Selective treatments" }],
          text: "Selective treatment",
        };
        narrativeItem = "Medical interventions: Selective treatment";
      } else if (
        (hasSystemCode(codeCc, LOINC, "LA33475-7") || (!strict && hasSystemCode(codeCc, SCT, "133918004"))) &&
        (hasSystemCode(codeCc, SCT, "133918004") || !strict) &&
        (!codeCc.text || codeCc.text === "Comfort-focused treatment")
      ) {
        outCode = {
          coding: [
            { system: LOINC, code: "LA33475-7", display: "Comfort-focused treatments" },
            { system: SCT, code: "133918004", display: "Comfort measures" },
          ],
          text: "Comfort-focused treatment",
        };
        narrativeItem = "Medical interventions: Comfort-focused treatment";
      } else {
        narrativeItem = `Medical interventions: ${summarizeCc(codeCc)}`;
      }

      let note: [{ text: string }] | undefined;
      if (Array.isArray(sr.note) && sr.note.length > 0) {
        const rawN = isRecord(sr.note[0]) ? sanitizeText(sr.note[0].text, { stripControlChars: true }) : undefined;
        if (rawN) {
          if (utf8ByteLength(rawN) > 240) {
            const trimmed = truncateUtf8(rawN, 240).trim();
            if (trimmed) note = [{ text: trimmed }];
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "ServiceRequest",
              path: "note",
              reason: "Medical Interventions order note exceeded 240-byte limit and was truncated",
              summary: truncateUtf8(rawN, 80),
            });
          } else {
            note = [{ text: rawN }];
          }
        }
        if (sr.note.length > 1) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "ServiceRequest",
            path: "note",
            reason: `Medical Interventions order had ${sr.note.length} notes; adi-polst carries only the first`,
          });
        }
      }

      orderSlots.set("interv", {
        entryIndex: e.entryIndex,
        slot: "interv",
        intent: orderIntent,
        category: [
          {
            coding: [
              { system: LOINC, code: "93037-0", display: "Portable Medical Order Form" },
              {
                system: LOINC,
                code: "100823-4",
                display: "Initial portable medical treatment orders",
              },
            ],
          },
        ],
        code: outCode,
        ...(note ? { note } : {}),
        narrativeItem,
        authoredOn,
      });
    } else {
      const det = normalizeDetailOrder(sr, slot, strict);
      if (det.error) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "ServiceRequest",
          path: "orderDetail",
          reason: det.error,
          summary: summarizeResource(sr),
        });
        continue;
      }
      if (sr.note !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "ServiceRequest",
          path: "note",
          reason: `Note on ${slot} ServiceRequest not carried (adi-polst allows note only on Medical Interventions order)`,
        });
      }
      orderSlots.set(slot, {
        entryIndex: e.entryIndex,
        slot,
        intent: orderIntent,
        category: det.category,
        code: det.code,
        ...(det.doNotPerform !== undefined ? { doNotPerform: det.doNotPerform } : {}),
        ...(det.orderDetail ? { orderDetail: det.orderDetail } : {}),
        narrativeItem: det.narrativeItem,
        authoredOn,
      });
    }
  }

  // Keep any non-empty subset (1..=7) of independent POLST / PACIO PMO order slots in canonical order
  const ORDER_CANONICAL_SLOTS: ReadonlyArray<ExtractedOrderSlot["slot"]> = [
    "cpr",
    "interv",
    "intub",
    "nutr",
    "iv",
    "abx",
    "xfer",
  ];
  const keptOrders: ExtractedOrderSlot[] = [];
  if (orderSlots.size > 0) {
    for (const s of ORDER_CANONICAL_SLOTS) {
      const ord = orderSlots.get(s);
      if (!ord) continue;
      const entry = refMap.entries.find((e) => e.entryIndex === ord.entryIndex)!;
      mappedEntries.add(ord.entryIndex);
      checkResourceNarrative(entry.resource, ord.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(entry.resource, ord.entryIndex, structuralIgnored);
      logUnexpectedExtensions(entry.resource, ord.entryIndex, new Set(), clinicalUnmapped);
      if (ord.authoredOn && ord.authoredOn !== effectiveDate) {
        clinicalUnmapped.push({
          entryIndex: ord.entryIndex,
          resourceType: "ServiceRequest",
          path: "authoredOn",
          reason: `ServiceRequest.authoredOn (${ord.authoredOn}) differs from effectiveDate (${effectiveDate}); normalized to document effectiveDate`,
        });
      }
      keptOrders.push(ord);
    }
  }

  // 6. Care Experience Preferences (Observation) & Personal Goal (Goal)
  const prefObsBySlot = new Map<ExtractedPrefObs["slot"], ExtractedPrefObs>();

  // Pre-scan duplicate 75780-7 Observations (official PACIO Smith-Johnson mis-codes a palliative-care Observation as 75780-7)
  const locationObsEntries = refMap.entries.filter(
    (e) => e.resourceType === "Observation" && hasSystemCode(e.resource.code, LOINC, "75780-7"),
  );
  let preferredLocationEntryIdx: number | undefined;
  if (locationObsEntries.length > 1) {
    const best = locationObsEntries.find((e) => {
      const disp = codeableConceptLabel(e.resource.code)?.toLowerCase() ?? "";
      const val = typeof e.resource.valueString === "string" ? e.resource.valueString.toLowerCase() : "";
      return disp.includes("location") || disp.includes("final days") || val.includes("home") || val.includes("hospice");
    });
    preferredLocationEntryIdx = best?.entryIndex;
  }

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const obs = e.resource;
    const isOrgan = hasSystemCode(obs.code, LOINC, "75781-5");
    const isAutopsy = hasSystemCode(obs.code, LOINC, "75782-3");
    const isLocation = hasSystemCode(obs.code, LOINC, "75780-7");
    const isReligious = hasSystemCode(obs.code, LOINC, "81364-2");

    if (!isOrgan && !isAutopsy && !isLocation && !isReligious) {
      continue; // swept into clinicalUnmapped below
    }

    if (isLocation && preferredLocationEntryIdx !== undefined && e.entryIndex !== preferredLocationEntryIdx) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: "Duplicate LOINC 75780-7 Observation excluded (adi-polst carries one preferred location Observation)",
        summary: summarizeResource(obs),
      });
      continue;
    }

    const subOk = checkResourceSubject(obs, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statOk = checkExactStatus(obs, e.entryIndex, "status", "final", "adi-polst", clinicalUnmapped);
    if (!subOk || !statOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const slot: ExtractedPrefObs["slot"] = isOrgan
      ? "organ"
      : isAutopsy
        ? "autopsy"
        : isLocation
          ? "location"
          : "religious";

    if (prefObsBySlot.has(slot)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: `Duplicate ${slot} preference Observation excluded (adi-polst carries at most one per slot)`,
        summary: summarizeResource(obs),
      });
      continue;
    }

    const vcc = extractCodeableConcept(obs.valueCodeableConcept, ADI_CC_OPTS);
    const rawVstr = sanitizeText(obs.valueString, { stripControlChars: true });
    if (!vcc && !rawVstr) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "value[x]",
        reason: "Preference Observation missing valueCodeableConcept or valueString; excluded",
        summary: summarizeResource(obs),
      });
      continue;
    }

    const obsEffDate = extractAdiDate(obs.effectiveDateTime);
    let outVcc: Shc2AdiPolstCodeableConcept | undefined;
    let outVstr: string | undefined;
    let outCode: Shc2AdiPolstCodeableConcept;
    let narrativeItem: string;

    if (slot === "organ") {
      outCode = {
        coding: [
          {
            system: LOINC,
            code: "75781-5",
            display: "Thoughts on organ and tissue donations Narrative - Reported",
          },
        ],
      };
      if (vcc) {
        outVcc = vcc;
        narrativeItem = `Organ donation: ${summarizeCc(vcc)}`;
      } else if (!strict && rawVstr) {
        const keptText = utf8ByteLength(rawVstr) > 240 ? truncateUtf8(rawVstr, 240).trim() : rawVstr;
        if (utf8ByteLength(rawVstr) > 240) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueString",
            reason: "Organ donation text exceeded 240-byte limit and was truncated",
            summary: truncateUtf8(rawVstr, 80),
          });
        }
        outVcc = { text: keptText };
        narrativeItem = `Organ donation: ${keptText}`;
      } else {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueString",
          reason: "Organ donation Observation requires valueCodeableConcept in closed SHC2 ADI/POLST profile",
          summary: summarizeResource(obs),
        });
        continue;
      }
    } else if (slot === "autopsy") {
      outCode = {
        coding: [
          {
            system: LOINC,
            code: "75782-3",
            display: "Thoughts regarding autopsy Narrative - Reported",
          },
        ],
      };
      if (rawVstr === "Allowed" || rawVstr === "Not wanted") {
        outVstr = rawVstr;
        narrativeItem = `Autopsy: ${rawVstr}`;
      } else if (vcc) {
        outVcc = vcc;
        narrativeItem = `Autopsy: ${summarizeCc(vcc)}`;
      } else if (!strict && rawVstr) {
        const keptText = utf8ByteLength(rawVstr) > 240 ? truncateUtf8(rawVstr, 240).trim() : rawVstr;
        if (utf8ByteLength(rawVstr) > 240) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueString",
            reason: "Autopsy preference text exceeded 240-byte limit and was truncated",
            summary: truncateUtf8(rawVstr, 80),
          });
        }
        outVcc = { text: keptText };
        narrativeItem = `Autopsy: ${keptText}`;
      } else {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueString",
          reason: `Invalid autopsy valueString "${rawVstr ?? ""}" in closed SHC2 ADI/POLST profile`,
        });
        continue;
      }
    } else if (slot === "location") {
      outCode = {
        coding: [
          {
            system: LOINC,
            code: "75780-7",
            display: "Preferred location to spend final days if possible to choose Narrative - Reported",
          },
        ],
      };
      if (rawVstr === "Home" || rawVstr === "Hospice" || rawVstr === "Hospital") {
        outVstr = rawVstr;
        narrativeItem = `Preferred place of care: ${rawVstr}`;
      } else if (vcc) {
        outVcc = vcc;
        narrativeItem = `Preferred place of care: ${summarizeCc(vcc)}`;
      } else if (!strict && rawVstr) {
        const keptText = utf8ByteLength(rawVstr) > 240 ? truncateUtf8(rawVstr, 240).trim() : rawVstr;
        if (utf8ByteLength(rawVstr) > 240) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueString",
            reason: "Preferred location text exceeded 240-byte limit and was truncated",
            summary: truncateUtf8(rawVstr, 80),
          });
        }
        outVcc = { text: keptText };
        narrativeItem = `Preferred place of care: ${keptText}`;
      } else {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueString",
          reason: `Invalid preferred location valueString "${rawVstr ?? ""}" in closed SHC2 ADI/POLST profile`,
        });
        continue;
      }
    } else {
      outCode = {
        coding: [
          {
            system: LOINC,
            code: "81364-2",
            display: "Religious or cultural beliefs Narrative - Reported",
          },
        ],
      };
      const textVal = rawVstr ?? (vcc ? summarizeCc(vcc) : undefined);
      if (!textVal || (strict && !rawVstr)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueString",
          reason: "Religious/cultural beliefs Observation requires valueString",
        });
        continue;
      }
      if (utf8ByteLength(textVal) > 240) {
        outVstr = truncateUtf8(textVal, 240).trim();
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueString",
          reason: "Religious/cultural beliefs note exceeded 240-byte limit and was truncated",
          summary: truncateUtf8(textVal, 80),
        });
      } else {
        outVstr = textVal;
      }
      narrativeItem = `Religious/cultural note: ${outVstr}`;
    }

    const obsPrecondition = extractEnclosedPrecondition(
      obs.extension,
      e.entryIndex,
      "Observation",
      "extension",
      clinicalUnmapped,
    );

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(obs, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(obs, e.entryIndex, structuralIgnored);
    logUnexpectedExtensions(obs, e.entryIndex, new Set([PACIO_ENCLOSED_PRECONDITION_EXT]), clinicalUnmapped);
    if (obsEffDate && obsEffDate !== effectiveDate) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Observation.effectiveDateTime (${obsEffDate}) differs from effectiveDate (${effectiveDate}); normalized to document effectiveDate`,
      });
    }

    prefObsBySlot.set(slot, {
      entryIndex: e.entryIndex,
      slot,
      code: outCode,
      ...(outVcc ? { valueCodeableConcept: outVcc } : {}),
      ...(outVstr ? { valueString: outVstr } : {}),
      ...(obsPrecondition ? { precondition: obsPrecondition } : {}),
      narrativeItem,
      effectiveDate: obsEffDate,
    });
  }

  // Personal Goal (0..1, PACIO ADI-PersonalGoal lifecycleStatus enum, LOINC 87528-6 / 81363-4)
  let extractedGoal:
    | {
        entryIndex: number;
        text: string;
        lifecycleStatus: GoalLifecycleStatus;
        precondition?: Shc2AdiPolstCodeableConcept;
      }
    | undefined;
  for (const e of refMap.entries) {
    if (e.resourceType !== "Goal") continue;
    const g = e.resource;
    const subOk = checkResourceSubject(g, e.entryIndex, refMap, scope, clinicalUnmapped);
    const rawLifecycle = typeof g.lifecycleStatus === "string" ? g.lifecycleStatus.trim() : "";
    const statOk = VALID_GOAL_LIFECYCLE_STATUSES.has(rawLifecycle as GoalLifecycleStatus);
    if (!statOk) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "lifecycleStatus",
        reason: `Goal.lifecycleStatus is "${rawLifecycle || "missing"}" (adi-polst excludes entered-in-error / unrecognized statuses)`,
        summary: summarizeResource(g),
      });
    }
    if (!subOk || !statOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    if (!isAdiPersonalGoal(g)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "category",
        reason: "Goal lacks LOINC 87528-6 / 81363-4 (Personal health goal) category; excluded",
        summary: summarizeResource(g),
      });
      continue;
    }
    const rawDesc = isRecord(g.description)
      ? sanitizeText(g.description.text, { stripControlChars: true })
      : undefined;
    if (!rawDesc) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "description.text",
        reason: "Goal missing description.text; excluded",
        summary: summarizeResource(g),
      });
      continue;
    }
    if (extractedGoal) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        reason: "Additional personal Goal excluded (adi-polst carries at most 1 Goal)",
        summary: truncateUtf8(rawDesc, 100),
      });
      continue;
    }

    let keptText = rawDesc;
    if (utf8ByteLength(rawDesc) > 280) {
      keptText = truncateUtf8(rawDesc, 280).trim();
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "description.text",
        reason: "Goal.description.text exceeded 280-byte limit and was truncated",
        summary: truncateUtf8(rawDesc, 80),
      });
    }
    const goalPrecondition = isRecord(g.description)
      ? extractEnclosedPrecondition(
          g.description.extension,
          e.entryIndex,
          "Goal",
          "description.extension",
          clinicalUnmapped,
        )
      : undefined;
    if (isRecord(g.description) && Array.isArray(g.description.extension)) {
      for (const dex of g.description.extension) {
        if (isRecord(dex) && typeof dex.url === "string" && dex.url !== PACIO_ENCLOSED_PRECONDITION_EXT) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Goal",
            path: "description.extension",
            reason: `Goal.description extension ${dex.url} is not carried by adi-polst compact model`,
          });
        }
      }
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(g, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(g, e.entryIndex, structuralIgnored);
    logUnexpectedExtensions(g, e.entryIndex, new Set(), clinicalUnmapped);
    extractedGoal = {
      entryIndex: e.entryIndex,
      text: keptText,
      lifecycleStatus: rawLifecycle as GoalLifecycleStatus,
      ...(goalPrecondition ? { precondition: goalPrecondition } : {}),
    };
  }

  // 7. Signing Clinician (Practitioner) & Attestation (Provenance)
  let practitioner: ExtractedPractitioner | undefined;
  const practEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  if (practEntries.length > 0) {
    const pe = practEntries[0]!;
    const pr = pe.resource;
    let npi: string | undefined;
    if (Array.isArray(pr.identifier)) {
      for (const idItem of pr.identifier) {
        if (isRecord(idItem) && idItem.system === US_NPI && typeof idItem.value === "string") {
          const clean = idItem.value.trim();
          if (/^[0-9]{10}$/.test(clean)) {
            npi = clean;
            break;
          }
          clinicalUnmapped.push({
            entryIndex: pe.entryIndex,
            resourceType: "Practitioner",
            path: "identifier",
            reason: `Practitioner US NPI "${clean}" is not 10 ASCII digits; omitted`,
          });
        }
      }
    }
    const name = extractPersonDisplayName(pr, 96);
    let phone: string | undefined;
    if (Array.isArray(pr.telecom)) {
      for (const t of pr.telecom) {
        if (isRecord(t) && t.system === "phone") {
          phone = sanitizeText(t.value, { maxBytes: 32, stripControlChars: true });
          if (phone) break;
        }
      }
    }
    let qualification: Shc2AdiPolstCodeableConcept | undefined;
    if (Array.isArray(pr.qualification) && isRecord(pr.qualification[0])) {
      qualification = extractCodeableConcept(pr.qualification[0].code, ADI_CC_OPTS);
    }

    if (npi || name || phone || qualification) {
      practitioner = { entryIndex: pe.entryIndex, npi, name, phone, qualification };
    } else {
      skippedEntries.add(pe.entryIndex);
      clinicalUnmapped.push({
        entryIndex: pe.entryIndex,
        resourceType: "Practitioner",
        reason: "Practitioner lacks representable NPI, name, phone, or qualification; excluded",
        summary: summarizeResource(pr),
      });
    }
    for (const extra of practEntries.slice(1)) {
      skippedEntries.add(extra.entryIndex);
      clinicalUnmapped.push({
        entryIndex: extra.entryIndex,
        resourceType: "Practitioner",
        reason: "Additional Practitioner ignored (adi-polst carries at most 1 signing clinician)",
        summary: summarizeResource(extra.resource),
      });
    }
  }

  let patientSignedDate: string | undefined;
  let clinicianSignedDate: string | undefined;
  let notarized = false;
  const witnesses: string[] = [];

  // Pull signature dates from Composition.attester if present
  let compPersonalDate: string | undefined;
  let compProfDate: string | undefined;
  if (primaryCompEntry && Array.isArray(primaryCompEntry.resource.attester)) {
    for (const att of primaryCompEntry.resource.attester) {
      if (!isRecord(att)) continue;
      const mode = typeof att.mode === "string" ? att.mode : "";
      const d = extractAdiDate(att.time);
      if (mode === "personal" && d) compPersonalDate = d;
      else if (mode === "professional" && d) compProfDate = d;
      else if (mode) {
        clinicalUnmapped.push({
          entryIndex: primaryCompEntry.entryIndex,
          resourceType: "Composition",
          path: "attester",
          reason: `Unsupported Composition.attester mode "${mode}"`,
        });
      }
    }
  }

  const provEntries = refMap.entries.filter((e) => e.resourceType === "Provenance");
  let mappedProvEntry: IndexedBundleEntry | undefined;
  if (provEntries.length > 0) {
    const pvEntry = provEntries[0]!;
    const pv = pvEntry.resource;

    if (isRecord(pv.activity)) {
      if (hasSystemCode(pv.activity, V3_DOC_COMP, "LA")) {
        notarized = true;
      } else if (hasSystemCode(pv.activity, V3_DATA_OP, "CREATE")) {
        notarized = false;
      } else {
        clinicalUnmapped.push({
          entryIndex: pvEntry.entryIndex,
          resourceType: "Provenance",
          path: "activity",
          reason: `Unsupported Provenance.activity (${codeableConceptLabel(pv.activity) ?? "unknown"})`,
        });
      }
    }

    if (Array.isArray(pv.agent)) {
      for (const ag of pv.agent) {
        if (!isRecord(ag)) continue;
        if (hasSystemCode(ag.type, PROV_PART_TYPE, "author") || hasSystemCode(ag.type, PROV_PART_TYPE, "verifier")) {
          // Handled via Patient / Practitioner refs
        } else if (hasSystemCode(ag.type, PROV_PART_TYPE, "attester")) {
          let wName: string | undefined;
          if (isRecord(ag.who)) {
            wName = sanitizeText(ag.who.display, { maxBytes: 96, stripControlChars: true });
            if (!wName && typeof ag.who.reference === "string") {
              const resolved = refMap.resolve(ag.who, pv);
              if (resolved) wName = extractPersonDisplayName(resolved.resource, 96);
            }
          }
          if (wName) {
            if (witnesses.length < 2) {
              witnesses.push(wName);
            } else {
              clinicalUnmapped.push({
                entryIndex: pvEntry.entryIndex,
                resourceType: "Provenance",
                path: "agent",
                reason: "Additional witness exceeds adi-polst maximum of 2 witnesses",
                summary: wName,
              });
            }
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: pvEntry.entryIndex,
            resourceType: "Provenance",
            path: "agent",
            reason: `Provenance.agent type "${codeableConceptLabel(ag.type) ?? "unknown"}" not carried by adi-polst compact model`,
          });
        }
      }
    }

    if (Array.isArray(pv.signature)) {
      for (const sig of pv.signature) {
        if (!isRecord(sig) || !Array.isArray(sig.type) || sig.type.length === 0) continue;
        const t0 = sig.type[0];
        if (!isRecord(t0)) continue;
        const whenDate = extractAdiDate(sig.when);
        if (!whenDate) continue;
        if (t0.system === ASTM_SIG && t0.code === "1.2.840.10065.1.12.1.1") {
          patientSignedDate = whenDate;
        } else if (t0.system === ASTM_SIG && t0.code === "1.2.840.10065.1.12.1.5") {
          clinicianSignedDate = whenDate;
        } else {
          clinicalUnmapped.push({
            entryIndex: pvEntry.entryIndex,
            resourceType: "Provenance",
            path: "signature",
            reason: `Unsupported Provenance.signature type "${String(t0.code ?? "unknown")}"`,
          });
        }
      }
    }

    const hasAttestationFacts =
      Boolean(patientSignedDate) ||
      Boolean(clinicianSignedDate) ||
      Boolean(practitioner) ||
      witnesses.length > 0 ||
      notarized;

    if (hasAttestationFacts) {
      mappedProvEntry = pvEntry;
      mappedEntries.add(pvEntry.entryIndex);
      checkResourceNarrative(pv, pvEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(pv, pvEntry.entryIndex, structuralIgnored);
      logUnexpectedExtensions(pv, pvEntry.entryIndex, new Set(), clinicalUnmapped);
    } else {
      skippedEntries.add(pvEntry.entryIndex);
      clinicalUnmapped.push({
        entryIndex: pvEntry.entryIndex,
        resourceType: "Provenance",
        reason: "Provenance carries no adi-polst attestation facts (signatures, clinician verifier, witnesses, or notarization)",
        summary: summarizeResource(pv),
      });
    }

    for (const extra of provEntries.slice(1)) {
      skippedEntries.add(extra.entryIndex);
      clinicalUnmapped.push({
        entryIndex: extra.entryIndex,
        resourceType: "Provenance",
        reason: "Additional Provenance ignored (adi-polst carries at most 1 Provenance)",
        summary: summarizeResource(extra.resource),
      });
    }
  }

  // Reconcile Composition.attester with Provenance signatures
  if (strict) {
    if (compPersonalDate && compPersonalDate !== patientSignedDate) {
      clinicalUnmapped.push({
        entryIndex: primaryCompEntry?.entryIndex,
        resourceType: "Composition",
        path: "attester",
        reason: "Composition personal attester does not match Provenance patient signature",
      });
    }
    if (compProfDate && (!practitioner || compProfDate !== clinicianSignedDate)) {
      clinicalUnmapped.push({
        entryIndex: primaryCompEntry?.entryIndex,
        resourceType: "Composition",
        path: "attester",
        reason: "Composition professional attester does not match Provenance clinician signature",
      });
    }
    if (consentHasPerformer && !patientSignedDate) {
      clinicalUnmapped.push({
        entryIndex: primaryConsentEntry?.entryIndex,
        resourceType: "Consent",
        path: "performer",
        reason: "Consent.performer requires patient signature in Provenance",
      });
    }
    if (practitioner && !mappedProvEntry) {
      clinicalUnmapped.push({
        entryIndex: practitioner.entryIndex,
        resourceType: "Practitioner",
        reason: "Practitioner entry requires a Provenance attestation entry in closed SHC2 ADI/POLST profile",
      });
    }
  } else {
    if (!patientSignedDate && compPersonalDate) patientSignedDate = compPersonalDate;
    if (!clinicianSignedDate && compProfDate) clinicianSignedDate = compProfDate;
  }

  // Mark Practitioner as mapped if we are emitting it (with Provenance)
  const hasAttestation =
    Boolean(patientSignedDate) ||
    Boolean(clinicianSignedDate) ||
    Boolean(practitioner) ||
    witnesses.length > 0 ||
    notarized;

  if (practitioner) {
    const pe = refMap.entries.find((e) => e.entryIndex === practitioner!.entryIndex)!;
    mappedEntries.add(pe.entryIndex);
    checkResourceNarrative(pe.resource, pe.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pe.resource, pe.entryIndex, structuralIgnored);
    logUnexpectedExtensions(pe.resource, pe.entryIndex, new Set(), clinicalUnmapped);
  }

  // Check minimum clinical content required by adi-polst.wasm
  const prefObsOrdered: ExtractedPrefObs[] = [];
  for (const s of ["organ", "autopsy", "location", "religious"] as const) {
    const item = prefObsBySlot.get(s);
    if (item) prefObsOrdered.push(item);
  }

  // 8. Sweep remaining unmapped entries honestly into clinicalUnmapped[]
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
    let reason = `Resource type ${e.resourceType} is not supported by adi-polst compact model`;
    if (e.resourceType === "Observation") {
      const codeDisp = codeableConceptLabel(e.resource.code);
      reason = `Observation (${codeDisp ?? "unrecognized code"}) is not one of the 4 adi-polst care preference slots (75781-5, 75782-3, 75780-7, 81364-2)`;
    } else if (e.resourceType === "DocumentReference" || e.resourceType === "Binary") {
      reason = `${e.resourceType} document/attachment is not carried inline by adi-polst (use embedded shlink for wet-signed PDFs/documents)`;
    } else if (e.resourceType === "CarePlan" || e.resourceType === "List") {
      reason = `PACIO ADI ${e.resourceType} organizer/care plan is not carried by adi-polst compact model`;
    } else if (e.resourceType === "RelatedPerson") {
      reason = "Non-healthcare-agent RelatedPerson (e.g. notary/witness) is not carried as a proxy resource by adi-polst";
    }
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason,
      summary: summarizeResource(e.resource),
    });
  }

  // 9. Strict closed-profile audit
  if (strict) {
    auditStrictClosedAdiProfile(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || skippedEntries.size > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      const count = clinicalUnmapped.length;
      const reason =
        preview || `${sourceEntries - mappedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
      throw new FromBundleStrictError(
        `Strict SHC2 ADI/POLST projection refused (${count} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  const hasClinicalContent =
    keptOrders.length > 0 || proxies.length > 0 || prefObsOrdered.length > 0 || extractedGoal !== undefined;
  if (!hasClinicalContent) {
    throw new Error(
      "Bundle contains no representable POLST/PMO orders, healthcare proxies, care preferences, or personal goal for adi-polst",
    );
  }

  // 10. Assemble canonical closed Shc2AdiPolstBundle (sequential resource:0..N)
  const docTypeInfo = classifyBuiltinDocumentType(
    primaryCompEntry?.resource,
    keptOrders.length > 0,
    proxies.length > 0 || prefObsOrdered.length > 0 || extractedGoal !== undefined,
  );

  // Assign deterministic sequential indices:
  // 0: Composition, 1: Patient, next proxies, next Consent, next orders, next prefObs + goal, optional Practitioner, optional Provenance
  let idx = 2;
  const proxyRefs: string[] = [];
  for (let i = 0; i < proxies.length; i++) {
    proxyRefs.push(`resource:${idx++}`);
  }
  const consentRef = `resource:${idx++}`;
  const orderRefs: string[] = [];
  for (let i = 0; i < keptOrders.length; i++) {
    orderRefs.push(`resource:${idx++}`);
  }
  const prefRefs: string[] = [];
  for (let i = 0; i < prefObsOrdered.length; i++) {
    prefRefs.push(`resource:${idx++}`);
  }
  const goalRef = extractedGoal ? `resource:${idx++}` : undefined;
  const practRef = practitioner ? `resource:${idx++}` : undefined;
  const provRef = hasAttestation ? `resource:${idx++}` : undefined;

  // Build Composition.section[]
  const sections: Shc2AdiPolstCompositionSection[] = [];
  if (keptOrders.length > 0) {
    sections.push({
      title: "Portable Medical Orders",
      code: { coding: [{ system: LOINC, code: "93037-0", display: "Portable Medical Order Form" }] },
      text: makeSectionNarrative(keptOrders.map((o) => o.narrativeItem)),
      entry: orderRefs.map((reference) => ({ reference })),
    });
  }
  if (proxies.length > 0) {
    sections.push({
      title: "Healthcare Agents",
      code: { coding: [{ system: LOINC, code: "81335-2", display: "Patient Healthcare agent" }] },
      text: makeSectionNarrative(
        proxies.map(
          (p, i) => `Priority ${i + 1}: ${p.name} (${summarizeCc(p.relationship)}, ${p.telecom[0]!.value})`,
        ),
      ),
      entry: proxyRefs.map((reference) => ({ reference })),
    });
  }
  if (prefObsOrdered.length > 0 || extractedGoal) {
    const prefItems = [
      ...prefObsOrdered.map((p) => p.narrativeItem),
      ...(extractedGoal ? [`What matters most: ${extractedGoal.text}`] : []),
    ];
    const prefEntryRefs = [
      ...prefRefs.map((reference) => ({ reference })),
      ...(goalRef ? [{ reference: goalRef }] : []),
    ];
    sections.push({
      title: "Care Experience Preferences and Goals",
      code: {
        coding: [
          {
            system: LOINC,
            code: "81337-8",
            display: "Patient Goals, preferences, and priorities upon death",
          },
        ],
      },
      text: makeSectionNarrative(prefItems),
      entry: prefEntryRefs,
    });
  }
  const authSummary = `Effective ${effectiveDate}${reviewDate ? `; review ${reviewDate}` : ""}${jurisdiction ? ` (${jurisdiction})` : ""}`;
  sections.push({
    title: "Advance Directive Consent and Authority",
    code: { coding: [{ system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" }] },
    text: makeSectionNarrative([authSummary]),
    entry: [{ reference: consentRef }, ...(provRef ? [{ reference: provRef }] : [])],
  });

  const attesters: Shc2AdiPolstAttester[] = [];
  if (patientSignedDate) {
    attesters.push({
      mode: "personal",
      time: `${patientSignedDate}T00:00:00Z`,
      party: { reference: "resource:1" },
    });
  }
  if (clinicianSignedDate && practRef) {
    attesters.push({
      mode: "professional",
      time: `${clinicianSignedDate}T00:00:00Z`,
      party: { reference: practRef },
    });
  }

  const compExtensions: [Shc2AdiPolstDocumentRevokeStatusExtension] | undefined = revokeStatus
    ? [{ url: PACIO_REVOKE_STATUS_EXT, valueCode: revokeStatus }]
    : undefined;

  const compResource: Shc2AdiPolstComposition = {
    resourceType: "Composition",
    id: "0",
    meta: { profile: [SHC2_ADI_POLST_COMPOSITION_PROFILE] },
    ...(compExtensions ? { extension: compExtensions } : {}),
    status: "final",
    type: docTypeInfo.type,
    category: [
      { coding: [{ system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" }] },
    ],
    subject: { reference: "resource:1" },
    date: `${effectiveDate}T00:00:00Z`,
    author: [{ reference: practRef ?? "resource:1" }],
    title: docTypeInfo.title,
    ...(attesters.length > 0 ? { attester: attesters } : {}),
    section: sections,
  };

  const patientResource: Shc2AdiPolstPatient = {
    resourceType: "Patient",
    id: "1",
    meta: { profile: [SHC2_ADI_POLST_PATIENT_PROFILE] },
    identifier: [effectivePatientIdentifier],
    name: [{ family: hn.family, given: hn.given }],
    ...(gender ? { gender } : {}),
    birthDate,
    ...(addrInfo.text ? { address: [{ text: addrInfo.text }] } : {}),
  };

  const entries: Shc2AdiPolstBundleEntry[] = [
    { fullUrl: "resource:0", resource: compResource },
    { fullUrl: "resource:1", resource: patientResource },
  ];

  // Proxies
  const consentActors: Shc2AdiPolstConsentActor[] = [];
  for (let i = 0; i < proxies.length; i++) {
    const p = proxies[i]!;
    const ref = proxyRefs[i]!;
    const idStr = ref.slice("resource:".length);
    const proxyRes: Shc2AdiPolstProxy = {
      resourceType: "RelatedPerson",
      id: idStr,
      meta: { profile: [SHC2_ADI_POLST_PROXY_PROFILE] },
      text: makeSimpleNarrative(`Priority ${i + 1}: ${p.name}`),
      active: true,
      patient: { reference: "resource:1" },
      relationship: [
        {
          coding: [{ system: V3_ROLE, code: "HPOWATT", display: "healthcare power of attorney" }],
          text: truncateUtf8(`Priority ${i + 1}: ${p.scopeLabel}`, 240),
        },
        p.relationship,
      ],
      name: [{ text: p.name }],
      telecom: p.telecom,
    };
    entries.push({ fullUrl: ref, resource: proxyRes });
    consentActors.push({ role: p.scopeRole, reference: { reference: ref } });
  }

  // Consent
  const consentCategories: Shc2AdiPolstCodeableConcept[] = [
    {
      coding: [
        { system: LOINC, code: "42348-3", display: "Advance Healthcare Directives" },
        ...(docTypeInfo.isPolst && !docTypeInfo.customType
          ? [
              {
                system: LOINC,
                code: "100821-8",
                display: "National POLST form: portable medical order panel",
              },
            ]
          : []),
      ],
    },
    ...(docTypeInfo.customType ? [docTypeInfo.customType] : []),
  ];

  const consentResource: Shc2AdiPolstConsent = {
    resourceType: "Consent",
    id: consentRef.slice("resource:".length),
    meta: { profile: [SHC2_ADI_POLST_CONSENT_PROFILE] },
    status: "active",
    scope: {
      coding: [{ system: CONSENT_SCOPE, code: "adr", display: "Advanced Care Directive" }],
    },
    category: consentCategories,
    patient: { reference: "resource:1" },
    dateTime: effectiveDate,
    ...(patientSignedDate ? { performer: [{ reference: "resource:1" }] } : {}),
    policyRule: { text: jurisdiction ?? UNSPECIFIED_JURISDICTION },
    provision: {
      type: "permit",
      period: {
        start: effectiveDate,
        ...(reviewDate ? { end: reviewDate } : {}),
      },
      ...(consentActors.length > 0 ? { actor: consentActors } : {}),
    },
  };
  entries.push({ fullUrl: consentRef, resource: consentResource });

  // Orders
  for (let i = 0; i < keptOrders.length; i++) {
    const o = keptOrders[i]!;
    const ref = orderRefs[i]!;
    const orderRes: Shc2AdiPolstOrder = {
      resourceType: "ServiceRequest",
      id: ref.slice("resource:".length),
      meta: { profile: [SHC2_ADI_POLST_ORDER_PROFILE] },
      status: "active",
      intent: o.intent,
      category: o.category,
      ...(o.doNotPerform !== undefined ? { doNotPerform: o.doNotPerform } : {}),
      code: o.code,
      ...(o.orderDetail ? { orderDetail: o.orderDetail } : {}),
      subject: { reference: "resource:1" },
      authoredOn: effectiveDate,
      ...(practRef ? { requester: { reference: practRef } } : {}),
      ...(o.note ? { note: o.note } : {}),
    };
    entries.push({ fullUrl: ref, resource: orderRes });
  }

  // Care Preference Observations
  const PREF_NARRATIVE_TITLES: Record<ExtractedPrefObs["slot"], string> = {
    organ: "Organ donation preference",
    autopsy: "Autopsy preference",
    location: "Preferred place of care",
    religious: "Religious or cultural beliefs",
  };
  for (let i = 0; i < prefObsOrdered.length; i++) {
    const p = prefObsOrdered[i]!;
    const ref = prefRefs[i]!;
    const obsExt: [Shc2AdiPolstEnclosedPreconditionExtension] | undefined = p.precondition
      ? [{ url: PACIO_ENCLOSED_PRECONDITION_EXT, valueCodeableConcept: p.precondition }]
      : undefined;
    const obsRes: Shc2AdiPolstPreferenceObservation = {
      resourceType: "Observation",
      id: ref.slice("resource:".length),
      meta: { profile: [SHC2_ADI_POLST_PREF_OBS_PROFILE] },
      text: makeSimpleNarrative(PREF_NARRATIVE_TITLES[p.slot]),
      ...(obsExt ? { extension: obsExt } : {}),
      status: "final",
      category: [
        {
          coding: [
            {
              system: PACIO_PREF_CAT_CS,
              code: "care-experience-preference",
              display: "Care experience preference",
            },
            {
              system: LOINC,
              code: "81337-8",
              display: "Patient Goals, preferences, and priorities upon death",
            },
          ],
        },
      ],
      code: p.code,
      subject: { reference: "resource:1" },
      effectiveDateTime: effectiveDate,
      ...(p.valueCodeableConcept ? { valueCodeableConcept: p.valueCodeableConcept } : {}),
      ...(p.valueString ? { valueString: p.valueString } : {}),
    };
    entries.push({ fullUrl: ref, resource: obsRes });
  }

  // Personal Goal
  if (extractedGoal && goalRef) {
    const goalExt: [Shc2AdiPolstEnclosedPreconditionExtension] | undefined = extractedGoal.precondition
      ? [{ url: PACIO_ENCLOSED_PRECONDITION_EXT, valueCodeableConcept: extractedGoal.precondition }]
      : undefined;
    const goalRes: Shc2AdiPolstGoal = {
      resourceType: "Goal",
      id: goalRef.slice("resource:".length),
      meta: { profile: [SHC2_ADI_POLST_GOAL_PROFILE] },
      text: makeSimpleNarrative(extractedGoal.text),
      lifecycleStatus: extractedGoal.lifecycleStatus,
      category: [{ coding: [{ system: LOINC, code: "87528-6", display: "Personal health goal" }] }],
      description: {
        ...(goalExt ? { extension: goalExt } : {}),
        text: extractedGoal.text,
      },
      subject: { reference: "resource:1" },
      expressedBy: { reference: "resource:1" },
    };
    entries.push({ fullUrl: goalRef, resource: goalRes });
  }

  // Signing Clinician Practitioner
  if (practitioner && practRef) {
    const practRes: Shc2AdiPolstPractitioner = {
      resourceType: "Practitioner",
      id: practRef.slice("resource:".length),
      meta: { profile: [SHC2_ADI_POLST_PRACTITIONER_PROFILE] },
      ...(practitioner.npi ? { identifier: [{ system: US_NPI, value: practitioner.npi }] } : {}),
      ...(practitioner.name ? { name: [{ text: practitioner.name }] } : {}),
      ...(practitioner.phone ? { telecom: [{ system: "phone", value: practitioner.phone }] } : {}),
      ...(practitioner.qualification ? { qualification: [{ code: practitioner.qualification }] } : {}),
    };
    entries.push({ fullUrl: practRef, resource: practRes });
  }

  // Attestation Provenance
  if (hasAttestation && provRef) {
    const agents: Shc2AdiPolstProvenanceAgent[] = [];
    if (patientSignedDate || (!practRef && witnesses.length === 0)) {
      agents.push({
        type: { coding: [{ system: PROV_PART_TYPE, code: "author", display: "Author" }] },
        who: { reference: "resource:1" },
      });
    }
    if (practRef) {
      agents.push({
        type: { coding: [{ system: PROV_PART_TYPE, code: "verifier", display: "Verifier" }] },
        who: { reference: practRef },
      });
    }
    for (const w of witnesses) {
      agents.push({
        type: { coding: [{ system: PROV_PART_TYPE, code: "attester", display: "Attester" }] },
        who: { display: w },
      });
    }

    const sigs: Shc2AdiPolstSignature[] = [];
    if (patientSignedDate) {
      sigs.push({
        type: [{ system: ASTM_SIG, code: "1.2.840.10065.1.12.1.1", display: "Author's Signature" }],
        when: `${patientSignedDate}T00:00:00Z`,
        who: { reference: "resource:1" },
      });
    }
    if (clinicianSignedDate) {
      sigs.push({
        type: [
          { system: ASTM_SIG, code: "1.2.840.10065.1.12.1.5", display: "Verification Signature" },
        ],
        when: `${clinicianSignedDate}T00:00:00Z`,
        who: practRef ? { reference: practRef } : { display: "Signing Clinician" },
      });
    }

    const recordedDate = clinicianSignedDate ?? patientSignedDate ?? effectiveDate;
    const provRes: Shc2AdiPolstProvenance = {
      resourceType: "Provenance",
      id: provRef.slice("resource:".length),
      meta: { profile: [SHC2_ADI_POLST_PROVENANCE_PROFILE] },
      target: [{ reference: "resource:0" }],
      recorded: `${recordedDate}T00:00:00Z`,
      activity: notarized
        ? { coding: [{ system: V3_DOC_COMP, code: "LA", display: "legally authenticated" }] }
        : { coding: [{ system: V3_DATA_OP, code: "CREATE", display: "create" }] },
      agent: agents,
      ...(sigs.length > 0 ? { signature: sigs } : {}),
    };
    entries.push({ fullUrl: provRef, resource: provRes });
  }

  const closedBundle: Shc2AdiPolstBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_ADI_POLST_BUNDLE_PROFILE] },
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    type: "document",
    timestamp: bundleTimestamp ?? `${effectiveDate}T00:00:00Z`,
    entry: entries,
  };

  return {
    codecName: "adi-polst",
    igLabel: "HL7 FHIR R4 Advance Directives & Portable Medical Orders (PACIO ADI 2.0 / POLST)",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const ADI_POLST_FROM_BUNDLE: FromBundleProcessor<Shc2AdiPolstCardContents> = {
  codecName: "adi-polst",
  igLabel: "HL7 FHIR R4 Advance Directives & Portable Medical Orders (PACIO ADI 2.0 / POLST)",
  canProject,
  fromBundle,
};
