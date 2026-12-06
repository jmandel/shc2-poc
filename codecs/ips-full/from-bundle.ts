// Sender-side HL7 FHIR R4 IPS (International Patient Summary) Bundle -> `IpsFullModel` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkNarrativeObject,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  codeableConceptLabel,
  extractHumanName,
  firstCoding,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  normalizeFhirDate,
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
  type SinglePatientScopeOk,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  AdvanceDirective,
  Alert,
  Allergy,
  AllergyCategory,
  AllergyClinicalStatus,
  AllergyCriticality,
  CodeableConcept,
  ConsentStatus,
  DeviceStatus,
  FlagStatus,
  Immunization,
  ImmunizationStatus,
  IpsClinicalModel,
  IpsFullModel,
  MedicalDevice,
  Medication,
  MedicationStatus,
  ObservationEntry,
  ObservationInterpretation,
  Organization,
  Patient,
  Problem,
  ProblemClinicalStatus,
  Procedure,
  ProcedureStatus,
  Quantity,
  ResultCategory,
  Severity,
  VerificationStatus,
} from "./model.d.ts";

const SNOMED_SYSTEM = "http://snomed.info/sct";
const OBS_CAT_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";
const OBS_INTERP_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";

/** CodeSystems embedded in `ips-full.wasm`'s `TPK1` terminology pack (hydrating official displays on decode). */
const TPK1_CODE_SYSTEMS = new Set([
  "http://snomed.info/sct",
  "http://loinc.org",
  "http://www.nlm.nih.gov/research/umls/rxnorm",
  "http://hl7.org/fhir/sid/icd-10-cm",
  "http://www.whocc.no/atc",
  "http://standardterms.edqm.eu",
  "http://hl7.org/fhir/sid/cvx",
  "https://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
  "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
]);

interface FieldLogCtx {
  entryIndex?: number;
  resourceType: string;
  path: string;
}

/** Shared mutable projection state threaded cleanly across per-section helpers. */
interface IpsProjectionContext {
  readonly refMap: BundleRefMap;
  readonly scope: SinglePatientScopeOk;
  readonly clinicalUnmapped: FromBundleUnmappedItem[];
  readonly structuralIgnored: FromBundleIgnoredItem[];
  readonly mappedEntries: Set<number>;
  readonly skippedEntries: Set<number>;
  readonly entrySectionLoinc: Map<number, string>;
  readonly sectionOrderedIndices: Map<string, number[]>;
  summaryDate: string;
}

/** Replaces unpaired UTF-16 surrogates with U+FFFD so strict JSON/UTF-8 WASM parsers never reject dirty EHR text. */
function scrubUnpairedSurrogates(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const cu = s.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i]! + s[i + 1]!;
        i++;
      } else {
        out += "\ufffd";
      }
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      out += "\ufffd";
    } else {
      out += s[i]!;
    }
  }
  return out;
}

/**
 * Sanitizes text for `ips-full`, truncating to `maxBytes` UTF-8 bytes ONLY while logging an explicit
 * entry in `clinicalUnmapped[]` whenever truncation occurs.
 */
function sanitizeLoggedText(
  value: unknown,
  maxBytes: number,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
  opts?: { stripControlChars?: boolean },
): string | undefined {
  if (typeof value !== "string") return undefined;
  let cleaned = scrubUnpairedSurrogates(value).replace(/\u0000/g, "");
  if (opts?.stripControlChars) {
    cleaned = cleaned.replace(/[\u0001-\u001f\u007f]+/g, " ");
  }
  cleaned = cleaned.trim();
  if (cleaned.length === 0) return undefined;

  const origBytes = utf8ByteLength(cleaned);
  if (origBytes > maxBytes) {
    const truncated = truncateUtf8(cleaned, maxBytes).trim();
    if (ctx && clinicalUnmapped) {
      clinicalUnmapped.push({
        ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
        resourceType: ctx.resourceType,
        path: ctx.path,
        reason: `String exceeded ips-full maxLength (${maxBytes} UTF-8 bytes) and was truncated`,
        summary: `${truncateUtf8(cleaned, 100)}… (${origBytes} B -> ${utf8ByteLength(truncated)} B)`,
      });
    }
    return truncated.length > 0 ? truncated : undefined;
  }
  return cleaned;
}

/**
 * Extracts a `CodeableConcept` for `ips-full`:
 * - Deduplicates repeated `(system, code)` codings cleanly before enforcing the 8-coding wire cap
 * - Logs truncation if > 8 distinct codings or any field exceeds 512 UTF-8 bytes
 * - When `text` is already present alongside a coding in one of the `TPK1` embedded systems, omits
 *   redundant `coding.display` so in-pack codes avoid spilling FSN/case-variant strings into the
 *   string pool while `text` preserves the source wording verbatim even for inactive/out-of-pack codes.
 */
function extractIpsConcept(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): CodeableConcept | undefined {
  if (!isRecord(raw)) return undefined;
  const deduped: { system?: string; code?: string; display?: string }[] = [];
  const seenKeys = new Map<string, number>();

  if (Array.isArray(raw.coding)) {
    for (let i = 0; i < raw.coding.length; i++) {
      const item = raw.coding[i];
      if (!isRecord(item)) continue;
      const system = sanitizeLoggedText(
        item.system,
        512,
        ctx ? { ...ctx, path: `${ctx.path}.coding[${i}].system` } : undefined,
        clinicalUnmapped,
      );
      const code = sanitizeLoggedText(
        item.code,
        512,
        ctx ? { ...ctx, path: `${ctx.path}.coding[${i}].code` } : undefined,
        clinicalUnmapped,
      );
      const display = sanitizeLoggedText(
        item.display,
        512,
        ctx ? { ...ctx, path: `${ctx.path}.coding[${i}].display` } : undefined,
        clinicalUnmapped,
      );
      if (!system && !code && !display) continue;

      const dedupeKey =
        system || code
          ? `0\u0000${system ?? ""}\u0000${code ?? ""}`
          : `1\u0000${display ?? ""}`;
      const existingIdx = seenKeys.get(dedupeKey);
      if (existingIdx !== undefined) {
        if (!deduped[existingIdx]!.display && display) {
          deduped[existingIdx]!.display = display;
        }
        continue;
      }

      const entry: { system?: string; code?: string; display?: string } = {};
      if (system) entry.system = system;
      if (code) entry.code = code;
      if (display) entry.display = display;
      seenKeys.set(dedupeKey, deduped.length);
      deduped.push(entry);
    }
  }

  let codings = deduped;
  if (deduped.length > 8) {
    codings = deduped.slice(0, 8);
    if (ctx && clinicalUnmapped) {
      clinicalUnmapped.push({
        ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
        resourceType: ctx.resourceType,
        path: `${ctx.path}.coding`,
        reason: `CodeableConcept had ${deduped.length} distinct codings; kept first 8 (ips-full maxItems)`,
        summary: deduped
          .slice(8)
          .map((c) => c.display ?? c.code ?? c.system ?? "")
          .filter(Boolean)
          .join(", "),
      });
    }
  }

  const text = sanitizeLoggedText(
    raw.text,
    512,
    ctx ? { ...ctx, path: `${ctx.path}.text` } : undefined,
    clinicalUnmapped,
  );
  if (codings.length === 0 && !text) return undefined;

  const cc: CodeableConcept = {};
  if (codings.length > 0) cc.coding = codings;
  if (text) cc.text = text;

  if (cc.text && cc.coding) {
    cc.coding = cc.coding.map((c) => {
      if (c.system && c.code && c.display && TPK1_CODE_SYSTEMS.has(c.system)) {
        return { system: c.system, code: c.code };
      }
      return c;
    });
  }
  return cc;
}

const IPS_DOC_LOINC = "60591-5";

const SECTION_LOINC = {
  allergies: "48765-2",
  medications: "10160-0",
  problems: "11450-4",
  immunizations: "11369-6",
  procedures: "47519-4",
  results: "30954-2",
  vitalSigns: "8716-3",
  devices: "46264-8",
  socialHistory: "29762-2",
  pregnancy: "10162-6",
  advanceDirectives: "42348-3",
  alerts: "104605-1",
} as const;

const CAPS = {
  problems: 64,
  allergies: 64,
  medications: 64,
  immunizations: 64,
  procedures: 64,
  results: 128,
  vitalSigns: 64,
  devices: 32,
  socialHistory: 32,
  pregnancy: 32,
  advanceDirectives: 16,
  alerts: 32,
} as const;

const IPS_CLINICAL_TYPES = new Set([
  "AllergyIntolerance",
  "Condition",
  "MedicationStatement",
  "MedicationRequest",
  "Immunization",
  "Procedure",
  "DeviceUseStatement",
  "Consent",
  "Flag",
]);

const SINGLE_DOMAIN_OBS_CODES = new Set([
  // Blood pressure panels & components
  "85354-9",
  "55284-4",
  "85353-1",
  "8480-6",
  "8462-4",
  "8867-4",
  "96607-7",
  "96608-5",
  "96609-3",
  "bp-category",
  // CGM / glucose & AGP summaries
  "99504-3",
  "15074-8",
  "14745-4",
  "2339-0",
  "97507-8",
  "97506-0",
  "97510-2",
  "104638-2",
  "cgm-summary",
  "mean-glucose-mass-per-volume",
  "times-in-ranges",
  "gmi",
  "cv",
  "days-of-wear",
  "sensor-active-percentage",
]);

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_PROBLEM_CLINICAL = new Set<ProblemClinicalStatus>([
  "active",
  "recurrence",
  "relapse",
  "inactive",
  "remission",
  "resolved",
]);
const VALID_VERIFICATION = new Set<VerificationStatus>([
  "unconfirmed",
  "provisional",
  "differential",
  "confirmed",
  "refuted",
  "entered-in-error",
]);
const VALID_ALLERGY_CLINICAL = new Set<AllergyClinicalStatus>(["active", "inactive", "resolved"]);
const VALID_ALLERGY_CAT = new Set<AllergyCategory>(["food", "medication", "environment", "biologic"]);
const VALID_CRITICALITY = new Set<AllergyCriticality>(["low", "high", "unable-to-assess"]);
const VALID_SEVERITY = new Set<Severity>(["mild", "moderate", "severe"]);
const VALID_MED_STATUS = new Set<MedicationStatus>([
  "active",
  "completed",
  "entered-in-error",
  "intended",
  "stopped",
  "on-hold",
  "unknown",
  "not-taken",
]);
const VALID_IMM_STATUS = new Set<ImmunizationStatus>(["completed", "entered-in-error", "not-done"]);
const VALID_PROC_STATUS = new Set<ProcedureStatus>([
  "preparation",
  "in-progress",
  "not-done",
  "on-hold",
  "stopped",
  "completed",
  "entered-in-error",
  "unknown",
]);
const VALID_DEVICE_STATUS = new Set<DeviceStatus>([
  "active",
  "completed",
  "entered-in-error",
  "intended",
  "stopped",
  "on-hold",
]);
const VALID_CONSENT_STATUS = new Set<ConsentStatus>([
  "draft",
  "proposed",
  "active",
  "rejected",
  "inactive",
  "entered-in-error",
]);
const VALID_FLAG_STATUS = new Set<FlagStatus>(["active", "inactive", "entered-in-error"]);

const FAST_PROBLEM_SEVERITY: Record<string, { kw: Severity; disp: string }> = {
  "255604002": { kw: "mild", disp: "Mild" },
  "6736007": { kw: "moderate", disp: "Moderate" },
  "24484000": { kw: "severe", disp: "Severe" },
};

const FAST_INTERP: Record<string, string> = {
  N: "Normal",
  H: "High",
  L: "Low",
  HH: "Critical high",
  LL: "Critical low",
  A: "Abnormal",
};

const PREGNANCY_OBS_LOINC = new Set([
  "82810-3", // Pregnancy status
  "11778-8", // Delivery date Estimated
  "11779-6",
  "11780-4",
  "11636-8", // Births live
  "11637-6",
  "11638-4",
  "11639-2",
  "11640-0",
  "11977-6", // Parity
  "11996-6", // Gravidity
  "8665-2", // Last menstrual period
]);

function normalizeQuantityValue(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  if (Object.is(raw, -0) || Math.abs(raw) < 1e-12) return 0;
  // ips-full Decimal supports up to 18 significant digits and scale 0..=12.
  if (Math.abs(raw) >= 1e18) return undefined;
  const rounded = Math.abs(raw) >= 1e15 ? Math.round(raw) : Number(raw.toFixed(12));
  if (!Number.isFinite(rounded) || Math.abs(rounded) >= 1e18) return undefined;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractQuantity(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): Quantity | undefined {
  if (!isRecord(raw)) return undefined;
  const value = normalizeQuantityValue(raw.value);
  if (value === undefined) return undefined;
  const unit =
    sanitizeLoggedText(
      raw.code ?? raw.unit,
      64,
      ctx ? { ...ctx, path: `${ctx.path}.unit` } : undefined,
      clinicalUnmapped,
      { stripControlChars: true },
    ) ?? "1";
  return { value, unit };
}

function formatQuantityText(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.value !== "number" || !Number.isFinite(raw.value)) return undefined;
  const comp = typeof raw.comparator === "string" && raw.comparator.trim() ? raw.comparator.trim() : "";
  const rawUnit = sanitizeText(raw.unit ?? raw.code, { maxBytes: 32, stripControlChars: true });
  const unit = rawUnit === "mm[Hg]" ? "mmHg" : rawUnit;
  const numPart = comp ? `${comp} ${raw.value}` : String(raw.value);
  return unit ? `${numPart} ${unit}` : numPart;
}

function formatRatioText(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  const numStr = formatQuantityText(raw.numerator);
  const denStr = formatQuantityText(raw.denominator);
  if (numStr && denStr) return `${numStr} / ${denStr}`;
  return numStr ?? denStr;
}

function formatRangeText(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  const parts = [formatQuantityText(raw.low), formatQuantityText(raw.high)].filter(Boolean);
  return parts.length > 0 ? parts.join(" – ") : undefined;
}

function formatReferenceRanges(raw: unknown): string | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const parts: string[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const text = sanitizeText(item.text, { maxBytes: 128, stripControlChars: true });
    if (text) {
      parts.push(text);
      continue;
    }
    const low = formatQuantityText(item.low);
    const high = formatQuantityText(item.high);
    if (low && high) parts.push(`${low} – ${high}`);
    else if (low) parts.push(`>= ${low}`);
    else if (high) parts.push(`<= ${high}`);
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

function checkResourceNotes(
  res: FhirResource,
  entryIndex: number,
  resourceType: string,
  modelName: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (!Array.isArray(res.note)) return;
  const texts: string[] = [];
  for (const n of res.note) {
    if (isRecord(n) && typeof n.text === "string" && n.text.trim()) {
      texts.push(n.text.trim());
    }
  }
  if (texts.length === 0) return;
  clinicalUnmapped.push({
    ...(entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path: "note",
    reason: `${resourceType} free-text note not carried by ips-full ${modelName} model`,
    summary: truncateUtf8(texts.join("; "), 140),
  });
}

/** Validates a required status field against a wire-supported set without silently defaulting. */
function requireValidStatus<T extends string>(
  res: FhirResource,
  entryIndex: number,
  validSet: ReadonlySet<T>,
  clinicalUnmapped: FromBundleUnmappedItem[],
): T | undefined {
  const raw = typeof res.status === "string" ? res.status.trim() : "";
  if (raw && validSet.has(raw as T)) {
    return raw as T;
  }
  const resourceType = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  const actual = raw ? `"${raw}"` : "missing";
  clinicalUnmapped.push({
    ...(entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path: "status",
    reason: `${resourceType}.status is ${actual} (cannot safely default to a different status without altering clinical meaning); excluded`,
    summary: summarizeResource(res),
  });
  return undefined;
}

function extractAuthorOrg(
  entry: IndexedBundleEntry | undefined,
  refMap: BundleRefMap,
  mapped: Set<number>,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): Organization | undefined {
  if (!entry) return undefined;
  const res = entry.resource;
  if (entry.entryIndex >= 0) {
    mapped.add(entry.entryIndex);
    checkResourceNarrative(res, entry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, entry.entryIndex, structuralIgnored);
  }

  if (entry.resourceType === "Organization") {
    const name = sanitizeLoggedText(
      res.name,
      512,
      { entryIndex: entry.entryIndex, resourceType: "Organization", path: "name" },
      clinicalUnmapped,
    );
    if (!name) return undefined;
    let country: string | undefined;
    if (Array.isArray(res.address)) {
      for (const addr of res.address) {
        if (isRecord(addr)) {
          country = sanitizeLoggedText(
            addr.country,
            64,
            { entryIndex: entry.entryIndex, resourceType: "Organization", path: "address.country" },
            clinicalUnmapped,
          );
          if (country) break;
        }
      }
    }
    return country ? { name, country } : { name };
  }

  if (entry.resourceType === "Practitioner") {
    const hn = extractHumanName(res.name, { maxNameBytes: 256, maxGiven: 4 });
    const fullName = [hn.given?.join(" "), hn.family].filter(Boolean).join(" ").trim();
    const name = sanitizeLoggedText(
      fullName,
      512,
      { entryIndex: entry.entryIndex, resourceType: "Practitioner", path: "name" },
      clinicalUnmapped,
    );
    if (!name) return undefined;
    let country: string | undefined;
    if (Array.isArray(res.address)) {
      for (const addr of res.address) {
        if (isRecord(addr)) {
          country = sanitizeLoggedText(
            addr.country,
            64,
            { entryIndex: entry.entryIndex, resourceType: "Practitioner", path: "address.country" },
            clinicalUnmapped,
          );
          if (country) break;
        }
      }
    }
    return country ? { name, country } : { name };
  }

  if (entry.resourceType === "PractitionerRole") {
    const orgEntry = refMap.resolve(res.organization, res);
    if (orgEntry) {
      const org = extractAuthorOrg(orgEntry, refMap, mapped, clinicalUnmapped, structuralIgnored);
      if (org) {
        const pracEntry = refMap.resolve(res.practitioner, res);
        if (pracEntry && pracEntry.entryIndex >= 0) {
          mapped.add(pracEntry.entryIndex);
          checkResourceNarrative(pracEntry.resource, pracEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(pracEntry.resource, pracEntry.entryIndex, structuralIgnored);
        }
        return org;
      }
    }
    const pracEntry = refMap.resolve(res.practitioner, res);
    if (pracEntry) {
      return extractAuthorOrg(pracEntry, refMap, mapped, clinicalUnmapped, structuralIgnored);
    }
    const label = Array.isArray(res.code) ? codeableConceptLabel(res.code[0]) : undefined;
    const name = sanitizeLoggedText(
      label,
      512,
      { entryIndex: entry.entryIndex, resourceType: "PractitionerRole", path: "code" },
      clinicalUnmapped,
    );
    return name ? { name } : undefined;
  }

  if (entry.resourceType === "Device") {
    let name: string | undefined;
    if (Array.isArray(res.deviceName)) {
      for (const dn of res.deviceName) {
        if (isRecord(dn)) {
          name = sanitizeLoggedText(
            dn.name,
            512,
            { entryIndex: entry.entryIndex, resourceType: "Device", path: "deviceName.name" },
            clinicalUnmapped,
          );
          if (name) break;
        }
      }
    }
    if (!name) {
      name = sanitizeLoggedText(
        [res.manufacturer, res.modelNumber].filter((x) => typeof x === "string" && x.trim()).join(" ") ||
          codeableConceptLabel(res.type),
        512,
        { entryIndex: entry.entryIndex, resourceType: "Device", path: "type" },
        clinicalUnmapped,
      );
    }
    return name ? { name } : undefined;
  }

  return undefined;
}

function markSupportingRefs(
  res: FhirResource,
  refMap: BundleRefMap,
  mapped: Set<number>,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): void {
  const supportingTypes = new Set(["Organization", "Practitioner", "PractitionerRole", "Medication"]);
  const maybeMark = (ref: unknown) => {
    const target = refMap.resolve(ref, res);
    if (!target || target.entryIndex < 0 || mapped.has(target.entryIndex)) return;
    if (!supportingTypes.has(target.resourceType)) return;
    mapped.add(target.entryIndex);
    checkResourceNarrative(target.resource, target.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(target.resource, target.entryIndex, structuralIgnored);
    if (target.resourceType === "PractitionerRole") {
      maybeMark(target.resource.organization);
      maybeMark(target.resource.practitioner);
    }
  };

  for (const field of [
    "asserter",
    "recorder",
    "requester",
    "informationSource",
    "managingOrganization",
    "organization",
    "manufacturer",
    "custodian",
  ]) {
    maybeMark(res[field]);
  }
  for (const arrayField of ["author", "performer"]) {
    const arr = res[arrayField];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (isRecord(item) && isRecord(item.actor)) {
        maybeMark(item.actor);
      } else {
        maybeMark(item);
      }
    }
  }
}

function extractSeverity(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): Severity | CodeableConcept | undefined {
  const cc = extractIpsConcept(raw, ctx, clinicalUnmapped);
  if (!cc) return undefined;
  if (!cc.text && cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === SNOMED_SYSTEM && c0.code) {
      const fast = FAST_PROBLEM_SEVERITY[c0.code];
      if (fast && (!c0.display || c0.display.toLowerCase() === fast.disp.toLowerCase())) {
        return fast.kw;
      }
    }
  }
  return cc;
}

function extractInterpretation(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): ObservationInterpretation | CodeableConcept | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const cc = extractIpsConcept(first, ctx, clinicalUnmapped);
  if (!cc) return undefined;
  if (!cc.text && cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === OBS_INTERP_SYSTEM && c0.code && c0.code in FAST_INTERP) {
      const official = FAST_INTERP[c0.code]!;
      if (!c0.display || c0.display.toLowerCase() === official.toLowerCase()) {
        return c0.code as ObservationInterpretation;
      }
    }
  }
  return cc;
}

function extractResultCategory(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): ResultCategory | CodeableConcept | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const cc = extractIpsConcept(first, ctx, clinicalUnmapped);
  if (!cc) return undefined;
  if (!cc.text && cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === OBS_CAT_SYSTEM) {
      if (c0.code === "laboratory" && (!c0.display || c0.display.toLowerCase() === "laboratory")) {
        return undefined; // default laboratory
      }
      if (c0.code === "imaging" && (!c0.display || c0.display.toLowerCase() === "imaging")) {
        return "imaging";
      }
    }
  }
  return cc;
}

function mapMedicationStatus(
  res: FhirResource,
  entryIndex: number,
  clinicalUnmapped: FromBundleUnmappedItem[],
): MedicationStatus | undefined {
  const raw = typeof res.status === "string" ? res.status.trim() : "";
  if (!raw) return "unknown";
  if (res.resourceType === "MedicationRequest") {
    switch (raw) {
      case "active":
        return "active";
      case "on-hold":
        return "on-hold";
      case "completed":
        return "completed";
      case "stopped":
        return "stopped";
      case "cancelled":
        clinicalUnmapped.push({
          ...(entryIndex >= 0 ? { entryIndex } : {}),
          resourceType: "MedicationRequest",
          path: "status",
          reason:
            'MedicationRequest.status is "cancelled" (ips-full MedicationStatement.status has no "cancelled" value and cannot represent a cancelled order as "stopped" without altering clinical meaning); excluded',
          summary: summarizeResource(res),
        });
        return undefined;
      case "draft":
        return "intended";
      case "entered-in-error":
        return "entered-in-error";
      case "unknown":
        return "unknown";
      default:
        clinicalUnmapped.push({
          ...(entryIndex >= 0 ? { entryIndex } : {}),
          resourceType: "MedicationRequest",
          path: "status",
          reason: `Unrecognized MedicationRequest.status "${raw}" mapped to "unknown"`,
        });
        return "unknown";
    }
  }
  if (VALID_MED_STATUS.has(raw as MedicationStatus)) {
    return raw as MedicationStatus;
  }
  clinicalUnmapped.push({
    ...(entryIndex >= 0 ? { entryIndex } : {}),
    resourceType: String(res.resourceType ?? "MedicationStatement"),
    path: "status",
    reason: `Unrecognized MedicationStatement.status "${raw}" mapped to "unknown"`,
  });
  return "unknown";
}

function formatComponentsToString(
  components: unknown[],
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): string | undefined {
  let systolic: { val: string; unit?: string } | undefined;
  let diastolic: { val: string; unit?: string } | undefined;
  const otherParts: string[] = [];

  for (const comp of components) {
    if (!isRecord(comp)) continue;
    const isSys = hasCoding(comp.code, ["8480-6"]);
    const isDia = hasCoding(comp.code, ["8462-4"]);

    if ((isSys || isDia) && isRecord(comp.valueQuantity) && typeof comp.valueQuantity.value === "number") {
      const cmp = typeof comp.valueQuantity.comparator === "string" ? comp.valueQuantity.comparator.trim() : "";
      const val = cmp ? `${cmp}${comp.valueQuantity.value}` : String(comp.valueQuantity.value);
      const rawUnit = sanitizeText(comp.valueQuantity.unit ?? comp.valueQuantity.code, { maxBytes: 32 });
      const unit = rawUnit === "mm[Hg]" ? "mmHg" : rawUnit;
      if (isSys && !systolic) {
        systolic = { val, unit };
        continue;
      }
      if (isDia && !diastolic) {
        diastolic = { val, unit };
        continue;
      }
    }

    const label = codeableConceptLabel(comp.code);
    let valStr: string | undefined;
    if (isRecord(comp.valueQuantity)) {
      valStr = formatQuantityText(comp.valueQuantity);
    } else if (isRecord(comp.valueCodeableConcept)) {
      valStr = codeableConceptLabel(comp.valueCodeableConcept);
    } else if (typeof comp.valueString === "string" && comp.valueString.trim()) {
      valStr = comp.valueString.trim();
    } else if (typeof comp.valueBoolean === "boolean") {
      valStr = String(comp.valueBoolean);
    } else if (typeof comp.valueInteger === "number" && Number.isFinite(comp.valueInteger)) {
      valStr = String(comp.valueInteger);
    } else if (typeof comp.valueDateTime === "string" && comp.valueDateTime.trim()) {
      valStr = comp.valueDateTime.trim();
    } else if (isRecord(comp.dataAbsentReason)) {
      valStr = codeableConceptLabel(comp.dataAbsentReason);
    }
    if (valStr) {
      otherParts.push(label ? `${label}: ${valStr}` : valStr);
    }
  }

  const parts: string[] = [];
  if (systolic && diastolic) {
    const unit = systolic.unit ?? diastolic.unit;
    parts.push(unit ? `${systolic.val}/${diastolic.val} ${unit}` : `${systolic.val}/${diastolic.val}`);
  } else {
    if (systolic) {
      parts.push(`Systolic: ${systolic.unit ? `${systolic.val} ${systolic.unit}` : systolic.val}`);
    }
    if (diastolic) {
      parts.push(`Diastolic: ${diastolic.unit ? `${diastolic.val} ${diastolic.unit}` : diastolic.val}`);
    }
  }
  parts.push(...otherParts);

  if (parts.length === 0) return undefined;
  return sanitizeLoggedText(parts.join("; "), 512, ctx, clinicalUnmapped);
}

function classifyObservationSection(
  res: FhirResource,
  sectionLoinc: string | undefined,
): "results" | "vitalSigns" | "socialHistory" | "pregnancy" {
  if (sectionLoinc === SECTION_LOINC.vitalSigns) return "vitalSigns";
  if (sectionLoinc === SECTION_LOINC.socialHistory) return "socialHistory";
  if (sectionLoinc === SECTION_LOINC.pregnancy) return "pregnancy";
  if (sectionLoinc === SECTION_LOINC.results) return "results";

  if (Array.isArray(res.category)) {
    for (const cat of res.category) {
      if (hasCoding(cat, ["vital-signs"])) return "vitalSigns";
      if (hasCoding(cat, ["social-history"])) return "socialHistory";
    }
  }
  if (hasCoding(res.code, PREGNANCY_OBS_LOINC)) return "pregnancy";
  return "results";
}

function isIpsComposition(res: FhirResource): boolean {
  return res.resourceType === "Composition" && hasCoding(res.type, [IPS_DOC_LOINC]);
}

function orderedEntriesFor(
  ctx: IpsProjectionContext,
  sectionCode: string | undefined,
  predicate: (entry: IndexedBundleEntry) => boolean,
): IndexedBundleEntry[] {
  const out: IndexedBundleEntry[] = [];
  const seen = new Set<number>();
  if (sectionCode) {
    for (const idx of ctx.sectionOrderedIndices.get(sectionCode) ?? []) {
      const e = ctx.refMap.entries.find((x) => x.entryIndex === idx);
      if (e && predicate(e) && !seen.has(e.entryIndex)) {
        seen.add(e.entryIndex);
        out.push(e);
      }
    }
  }
  for (const e of ctx.refMap.entries) {
    if (predicate(e) && !seen.has(e.entryIndex)) {
      seen.add(e.entryIndex);
      out.push(e);
    }
  }
  return out;
}

function indexCompositionSections(ctx: IpsProjectionContext, compEntry: IndexedBundleEntry | undefined): void {
  if (!compEntry) return;
  ctx.mappedEntries.add(compEntry.entryIndex);
  checkResourceNarrative(compEntry.resource, compEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
  recordStructuralMeta(compEntry.resource, compEntry.entryIndex, ctx.structuralIgnored);

  const recordSectionTarget = (
    target: IndexedBundleEntry,
    secCode: string,
    list: number[],
    visited: Set<number>,
  ) => {
    if (target.entryIndex < 0 || visited.has(target.entryIndex)) return;
    visited.add(target.entryIndex);
    if (!ctx.entrySectionLoinc.has(target.entryIndex)) {
      ctx.entrySectionLoinc.set(target.entryIndex, secCode);
    }
    if (!list.includes(target.entryIndex)) {
      list.push(target.entryIndex);
    }
    if (target.resourceType === "Observation" && Array.isArray(target.resource.hasMember)) {
      for (const mRef of target.resource.hasMember) {
        const member = ctx.refMap.resolve(mRef, target.resource);
        if (member && member.entryIndex >= 0) {
          recordSectionTarget(member, secCode, list, visited);
        }
      }
    }
  };

  if (!Array.isArray(compEntry.resource.section)) return;
  for (let sIdx = 0; sIdx < compEntry.resource.section.length; sIdx++) {
    const sec = compEntry.resource.section[sIdx];
    if (!isRecord(sec)) continue;
    checkNarrativeObject(
      sec.text,
      "Composition",
      compEntry.entryIndex,
      `section[${sIdx}].text`,
      ctx.clinicalUnmapped,
      ctx.structuralIgnored,
    );
    const secCode = firstCoding(sec.code)?.code;
    if (secCode && Array.isArray(sec.entry) && sec.entry.length > 0) {
      const list = ctx.sectionOrderedIndices.get(secCode) ?? [];
      const visited = new Set<number>();
      for (const ref of sec.entry) {
        const target = ctx.refMap.resolve(ref, compEntry.resource);
        if (target && target.entryIndex >= 0) {
          recordSectionTarget(target, secCode, list, visited);
        }
      }
      ctx.sectionOrderedIndices.set(secCode, list);
    } else if (isRecord(sec.emptyReason)) {
      const erCode = firstCoding(sec.emptyReason)?.code;
      const erLabel = codeableConceptLabel(sec.emptyReason) ?? erCode ?? "emptyReason";
      if (erCode === "nilknown") {
        ctx.structuralIgnored.push({
          entryIndex: compEntry.entryIndex,
          resourceType: "Composition",
          path: `section[${sIdx}].emptyReason`,
          reason: "Empty section emptyReason=nilknown ignored (re-synthesized for mandatory IPS sections)",
        });
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: compEntry.entryIndex,
          resourceType: "Composition",
          path: `section[${sIdx}].emptyReason`,
          reason: `Section emptyReason (${erLabel}) not preserved verbatim by ips-full`,
          summary: `${sanitizeText(sec.title, { maxBytes: 80 }) ?? secCode ?? `section[${sIdx}]`}: ${erLabel}`,
        });
      }
    }
  }
}

function extractSummaryDate(
  ctx: IpsProjectionContext,
  bundle: FhirResource,
  compEntry: IndexedBundleEntry | undefined,
): string {
  const rawDate = compEntry?.resource.date ?? bundle.timestamp;
  const summaryDate = normalizeFhirDate(rawDate, { stripMidnightUtc: true });
  if (summaryDate) return summaryDate;

  ctx.clinicalUnmapped.push({
    ...(compEntry ? { entryIndex: compEntry.entryIndex } : {}),
    resourceType: compEntry ? "Composition" : "Bundle",
    path: compEntry ? "date" : "timestamp",
    reason: "Summary date missing or unparseable; defaulted to 1970-01-01",
  });
  return "1970-01-01";
}

function extractIpsPatient(ctx: IpsProjectionContext): Patient {
  const patEntry = ctx.scope.primaryPatient;
  let family = "Unknown";
  let given: string[] = ["Unknown"];
  let birthDate = "1900-01-01";
  let gender: AdministrativeGender = "unknown";
  let identifier: string | undefined;

  if (patEntry && patEntry.resourceType === "Patient") {
    const pRes = patEntry.resource;
    ctx.mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(pRes, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "ips-full", ctx.clinicalUnmapped);

    // Check for oversized Patient.name fields before extracting
    if (Array.isArray(pRes.name)) {
      for (let nIdx = 0; nIdx < pRes.name.length; nIdx++) {
        const rawN = pRes.name[nIdx];
        if (!isRecord(rawN)) continue;
        if (typeof rawN.family === "string" && utf8ByteLength(rawN.family.trim()) > 512) {
          sanitizeLoggedText(
            rawN.family,
            512,
            { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `name[${nIdx}].family` },
            ctx.clinicalUnmapped,
          );
        }
        if (Array.isArray(rawN.given)) {
          if (rawN.given.length > 8) {
            ctx.clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: `name[${nIdx}].given`,
              reason: `Patient had ${rawN.given.length} given names; kept first 8 (ips-full maxItems)`,
            });
          }
          for (let gIdx = 0; gIdx < Math.min(rawN.given.length, 8); gIdx++) {
            const gVal = rawN.given[gIdx];
            if (typeof gVal === "string" && utf8ByteLength(gVal.trim()) > 512) {
              sanitizeLoggedText(
                gVal,
                512,
                { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `name[${nIdx}].given[${gIdx}]` },
                ctx.clinicalUnmapped,
              );
            }
          }
        }
      }
    }

    const hn = extractHumanName(pRes.name, { maxNameBytes: 512, maxGiven: 8 });
    if (hn.family) {
      family = scrubUnpairedSurrogates(hn.family);
    } else {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name.family",
        reason: "Patient family name missing; defaulted to 'Unknown'",
      });
    }
    if (hn.given && hn.given.length > 0) {
      given = hn.given.map((g) => scrubUnpairedSurrogates(g));
    } else {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name.given",
        reason: "Patient given name missing; defaulted to ['Unknown']",
      });
    }

    const parsedDob = normalizeFhirDate(pRes.birthDate, { stripMidnightUtc: true });
    if (parsedDob) {
      birthDate = parsedDob;
    } else {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "birthDate",
        reason: "Patient birthDate missing; defaulted to '1900-01-01'",
      });
    }

    if (typeof pRes.gender === "string" && pRes.gender.trim()) {
      const rawGender = pRes.gender.trim();
      if (VALID_GENDERS.has(rawGender as AdministrativeGender)) {
        gender = rawGender as AdministrativeGender;
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "gender",
          reason: `Unrecognized Patient.gender "${rawGender}" mapped to "unknown"`,
        });
      }
    }

    if (Array.isArray(pRes.identifier)) {
      let mrVal: string | undefined;
      let firstVal: string | undefined;
      for (let iIdx = 0; iIdx < pRes.identifier.length; iIdx++) {
        const ident = pRes.identifier[iIdx];
        if (!isRecord(ident)) continue;
        const val = sanitizeLoggedText(
          ident.value,
          512,
          { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `identifier[${iIdx}].value` },
          ctx.clinicalUnmapped,
        );
        if (!val) continue;
        if (!firstVal) firstVal = val;
        if (!mrVal && hasCoding(ident.type, ["MR"])) {
          mrVal = val;
        }
      }
      identifier = mrVal ?? firstVal;
    }
  } else {
    ctx.clinicalUnmapped.push({
      resourceType: "Patient",
      reason: "No Patient resource found in Bundle; placeholder patient populated",
    });
  }

  return {
    family,
    given,
    birthDate,
    gender,
    ...(identifier ? { identifier } : {}),
  };
}

function extractAuthorAndCustodian(
  ctx: IpsProjectionContext,
  compEntry: IndexedBundleEntry | undefined,
): { author: Organization; custodian?: Organization } {
  let author: Organization | undefined;
  let authorEntryIndex: number | undefined;

  if (compEntry && Array.isArray(compEntry.resource.author) && compEntry.resource.author.length > 0) {
    for (let i = 0; i < compEntry.resource.author.length; i++) {
      const authorRef = compEntry.resource.author[i];
      const resolved = ctx.refMap.resolve(authorRef, compEntry.resource);
      if (resolved) {
        if (!author) {
          author = extractAuthorOrg(
            resolved,
            ctx.refMap,
            ctx.mappedEntries,
            ctx.clinicalUnmapped,
            ctx.structuralIgnored,
          );
          if (author) authorEntryIndex = resolved.entryIndex;
        } else if (resolved.entryIndex >= 0 && !ctx.mappedEntries.has(resolved.entryIndex)) {
          ctx.mappedEntries.add(resolved.entryIndex);
          checkResourceNarrative(resolved.resource, resolved.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
          recordStructuralMeta(resolved.resource, resolved.entryIndex, ctx.structuralIgnored);
          markSupportingRefs(
            resolved.resource,
            ctx.refMap,
            ctx.mappedEntries,
            ctx.clinicalUnmapped,
            ctx.structuralIgnored,
          );
        }
      } else if (!author && isRecord(authorRef)) {
        const disp = sanitizeLoggedText(
          authorRef.display,
          512,
          { entryIndex: compEntry.entryIndex, resourceType: "Composition", path: `author[${i}].display` },
          ctx.clinicalUnmapped,
        );
        if (disp) author = { name: disp };
      }
    }
  }
  if (!author) {
    const firstOrg = ctx.refMap.entries.find((e) => e.resourceType === "Organization");
    if (firstOrg) {
      author = extractAuthorOrg(
        firstOrg,
        ctx.refMap,
        ctx.mappedEntries,
        ctx.clinicalUnmapped,
        ctx.structuralIgnored,
      );
      authorEntryIndex = firstOrg.entryIndex;
    }
  }
  if (!author) {
    author = { name: "Unknown Author" };
  }

  let custodian: Organization | undefined;
  if (compEntry && compEntry.resource.custodian) {
    const custResolved = ctx.refMap.resolve(compEntry.resource.custodian, compEntry.resource);
    if (custResolved) {
      if (custResolved.entryIndex !== authorEntryIndex) {
        const custOrg = extractAuthorOrg(
          custResolved,
          ctx.refMap,
          ctx.mappedEntries,
          ctx.clinicalUnmapped,
          ctx.structuralIgnored,
        );
        if (custOrg && (custOrg.name !== author.name || custOrg.country !== author.country)) {
          custodian = custOrg;
        }
      }
    } else if (isRecord(compEntry.resource.custodian)) {
      const disp = sanitizeLoggedText(
        compEntry.resource.custodian.display,
        512,
        { entryIndex: compEntry.entryIndex, resourceType: "Composition", path: "custodian.display" },
        ctx.clinicalUnmapped,
      );
      if (disp && disp !== author.name) {
        custodian = { name: disp };
      }
    }
  }

  return { author, custodian };
}

function projectAllergies(ctx: IpsProjectionContext): Allergy[] {
  const allergies: Allergy[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.allergies, (x) => x.resourceType === "AllergyIntolerance")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C2] ips-full Allergy model has no verificationStatus field; exclude anything other than "confirmed" or omitted.
    if (res.verificationStatus !== undefined) {
      const vsCode = firstCoding(res.verificationStatus)?.code;
      if (vsCode !== "confirmed") {
        const vsLabel = vsCode ?? codeableConceptLabel(res.verificationStatus) ?? "non-confirmed";
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "verificationStatus",
          reason: `AllergyIntolerance.verificationStatus is "${vsLabel}" (ips-full Allergy model cannot represent non-confirmed verificationStatus without altering clinical meaning); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
    }

    if (allergies.length >= CAPS.allergies) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.allergies} allergies`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "AllergyIntolerance missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const item: Allergy = { code };
    const cs = firstCoding(res.clinicalStatus)?.code;
    if (cs && VALID_ALLERGY_CLINICAL.has(cs as AllergyClinicalStatus)) {
      item.clinicalStatus = cs as AllergyClinicalStatus;
    }
    if (Array.isArray(res.category)) {
      for (const cat of res.category) {
        if (typeof cat === "string" && VALID_ALLERGY_CAT.has(cat as AllergyCategory)) {
          item.category = cat as AllergyCategory;
          break;
        }
      }
    }
    if (typeof res.criticality === "string" && VALID_CRITICALITY.has(res.criticality as AllergyCriticality)) {
      item.criticality = res.criticality as AllergyCriticality;
    }
    if (Array.isArray(res.reaction) && isRecord(res.reaction[0])) {
      const r0 = res.reaction[0];
      if (Array.isArray(r0.manifestation) && r0.manifestation.length > 0) {
        const manif = extractIpsConcept(
          r0.manifestation[0],
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "reaction[0].manifestation[0]" },
          ctx.clinicalUnmapped,
        );
        if (manif) item.reaction = manif;
        if (r0.manifestation.length > 1) {
          const extras = r0.manifestation
            .slice(1)
            .map((m) => codeableConceptLabel(m))
            .filter(Boolean)
            .join(", ");
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "reaction[0].manifestation",
            reason: `AllergyIntolerance reaction had ${r0.manifestation.length} manifestations; ips-full carries first only`,
            ...(extras ? { summary: extras } : {}),
          });
        }
      } else if (typeof r0.description === "string") {
        const desc = sanitizeLoggedText(
          r0.description,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "reaction[0].description" },
          ctx.clinicalUnmapped,
        );
        if (desc) item.reaction = { text: desc };
      }
      if (typeof r0.severity === "string" && VALID_SEVERITY.has(r0.severity as Severity)) {
        item.severity = r0.severity as Severity;
      }
      if (res.reaction.length > 1) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "reaction",
          reason: `AllergyIntolerance had ${res.reaction.length} reaction entries; ips-full carries first only`,
          summary: summarizeResource(res),
        });
      }
    }

    const onset = normalizeFhirDate(
      res.onsetDateTime ??
        (isRecord(res.onsetPeriod) ? res.onsetPeriod.start : undefined) ??
        res.onsetString,
      { stripMidnightUtc: true },
    );
    if (onset) {
      item.onset = onset;
    } else if (typeof res.onsetString === "string" && res.onsetString.trim()) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "onsetString",
        reason: "AllergyIntolerance non-date onsetString not carried by ips-full Allergy model",
        summary: truncateUtf8(res.onsetString.trim(), 140),
      });
    } else if (isRecord(res.onsetAge)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "onsetAge",
        reason: "AllergyIntolerance onsetAge not carried by ips-full Allergy model",
        summary: formatQuantityText(res.onsetAge) ?? summarizeResource(res),
      });
    } else if (isRecord(res.onsetRange)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "onsetRange",
        reason: "AllergyIntolerance onsetRange not carried by ips-full Allergy model",
        summary: summarizeResource(res),
      });
    }

    checkResourceNotes(res, e.entryIndex, "AllergyIntolerance", "Allergy", ctx.clinicalUnmapped);
    allergies.push(item);
  }
  return allergies;
}

function projectProblems(ctx: IpsProjectionContext): Problem[] {
  const problems: Problem[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.problems, (x) => x.resourceType === "Condition")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }
    if (problems.length >= CAPS.problems) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.problems} problems`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Condition missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const item: Problem = { code };
    const cs = firstCoding(res.clinicalStatus)?.code;
    if (cs && VALID_PROBLEM_CLINICAL.has(cs as ProblemClinicalStatus)) {
      item.clinicalStatus = cs as ProblemClinicalStatus;
    }
    const vs = firstCoding(res.verificationStatus)?.code;
    if (vs && VALID_VERIFICATION.has(vs as VerificationStatus)) {
      item.verificationStatus = vs as VerificationStatus;
    }
    const sev = extractSeverity(
      res.severity,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "severity" },
      ctx.clinicalUnmapped,
    );
    if (sev) item.severity = sev;

    const directOnset = normalizeFhirDate(
      res.onsetDateTime ?? (isRecord(res.onsetPeriod) ? res.onsetPeriod.start : undefined),
      { stripMidnightUtc: true },
    );
    if (directOnset) {
      item.onset = directOnset;
    } else if (typeof res.onsetString === "string" && res.onsetString.trim()) {
      const parsedStr = normalizeFhirDate(res.onsetString, { stripMidnightUtc: true });
      if (parsedStr) {
        item.onset = parsedStr;
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "onsetString",
          reason: "Condition non-date onsetString not carried by ips-full Problem model",
          summary: truncateUtf8(res.onsetString.trim(), 140),
        });
      }
    } else if (isRecord(res.onsetAge)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "onsetAge",
        reason: "Condition onsetAge not carried by ips-full Problem model",
        summary: formatQuantityText(res.onsetAge) ?? summarizeResource(res),
      });
    } else if (isRecord(res.onsetRange)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "onsetRange",
        reason: "Condition onsetRange not carried by ips-full Problem model",
        summary: summarizeResource(res),
      });
    } else if (typeof res.recordedDate === "string" && res.recordedDate.trim()) {
      // [H5] Never silently promote Condition.recordedDate to onsetDateTime.
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "recordedDate",
        reason: "Condition.recordedDate not carried by ips-full Problem model (not promoted to onsetDateTime)",
        summary: truncateUtf8(res.recordedDate.trim(), 80),
      });
    }

    if (
      res.abatementDateTime ||
      isRecord(res.abatementPeriod) ||
      isRecord(res.abatementAge) ||
      (typeof res.abatementString === "string" && res.abatementString.trim())
    ) {
      const path = res.abatementDateTime
        ? "abatementDateTime"
        : isRecord(res.abatementPeriod)
          ? "abatementPeriod"
          : isRecord(res.abatementAge)
            ? "abatementAge"
            : "abatementString";
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path,
        reason: "Condition abatement not carried by ips-full Problem model",
        summary: summarizeResource(res),
      });
    }
    checkResourceNotes(res, e.entryIndex, "Condition", "Problem", ctx.clinicalUnmapped);

    problems.push(item);
  }
  return problems;
}

function projectMedications(ctx: IpsProjectionContext): Medication[] {
  const medications: Medication[] = [];
  const loggedMedStrength = new WeakSet<FhirResource>();

  for (const e of orderedEntriesFor(
    ctx,
    SECTION_LOINC.medications,
    (x) => x.resourceType === "MedicationStatement" || x.resourceType === "MedicationRequest",
  )) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C3] Never project MedicationRequest.doNotPerform === true as an active/ordinary medication.
    if (res.resourceType === "MedicationRequest" && res.doNotPerform === true) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "doNotPerform",
        reason:
          "MedicationRequest.doNotPerform is true (ips-full Medication model cannot represent do-not-perform orders without inverting clinical meaning); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    // [H5] Validate status before mapping (excludes MedicationRequest.status === "cancelled").
    const status = mapMedicationStatus(res, e.entryIndex, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (medications.length >= CAPS.medications) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.medications} medications`,
        summary: summarizeResource(res),
      });
      continue;
    }

    let code = extractIpsConcept(
      res.medicationCodeableConcept,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "medicationCodeableConcept" },
      ctx.clinicalUnmapped,
    );
    let doseForm: CodeableConcept | undefined;

    if (!code && res.medicationReference) {
      const medEntry = ctx.refMap.resolve(res.medicationReference, res);
      if (medEntry && medEntry.resourceType === "Medication") {
        if (medEntry.entryIndex >= 0) {
          ctx.mappedEntries.add(medEntry.entryIndex);
          checkResourceNarrative(medEntry.resource, medEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
          recordStructuralMeta(medEntry.resource, medEntry.entryIndex, ctx.structuralIgnored);
          markSupportingRefs(
            medEntry.resource,
            ctx.refMap,
            ctx.mappedEntries,
            ctx.clinicalUnmapped,
            ctx.structuralIgnored,
          );
        }
        code = extractIpsConcept(
          medEntry.resource.code,
          { entryIndex: medEntry.entryIndex, resourceType: "Medication", path: "code" },
          ctx.clinicalUnmapped,
        );
        if (Array.isArray(medEntry.resource.ingredient)) {
          const shouldLogStrength = !loggedMedStrength.has(medEntry.resource);
          if (shouldLogStrength) loggedMedStrength.add(medEntry.resource);
          for (let iIdx = 0; iIdx < medEntry.resource.ingredient.length; iIdx++) {
            const ing = medEntry.resource.ingredient[iIdx];
            if (!isRecord(ing)) continue;
            if (!code && ing.itemCodeableConcept) {
              code = extractIpsConcept(
                ing.itemCodeableConcept,
                { entryIndex: medEntry.entryIndex, resourceType: "Medication", path: "ingredient.itemCodeableConcept" },
                ctx.clinicalUnmapped,
              );
            }
            if (shouldLogStrength && isRecord(ing.strength)) {
              const strText = formatRatioText(ing.strength);
              ctx.clinicalUnmapped.push({
                ...(medEntry.entryIndex >= 0 ? { entryIndex: medEntry.entryIndex } : {}),
                resourceType: "Medication",
                path: `ingredient[${iIdx}].strength`,
                reason: "Medication.ingredient.strength not carried by ips-full Medication model",
                ...(strText ? { summary: strText } : {}),
              });
            }
          }
        }
        doseForm = extractIpsConcept(
          medEntry.resource.form,
          { entryIndex: medEntry.entryIndex, resourceType: "Medication", path: "form" },
          ctx.clinicalUnmapped,
        );
      }
      if (!code && isRecord(res.medicationReference)) {
        const disp = sanitizeLoggedText(
          res.medicationReference.display,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "medicationReference.display" },
          ctx.clinicalUnmapped,
        );
        if (disp) code = { text: disp };
      }
    }

    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "medication[x]",
        reason: `${e.resourceType} missing medication code/reference; skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const item: Medication = { code, status };

    const dosageField = Array.isArray(res.dosage) ? "dosage" : "dosageInstruction";
    const dosageList = Array.isArray(res.dosage)
      ? res.dosage
      : Array.isArray(res.dosageInstruction)
        ? res.dosageInstruction
        : [];
    if (dosageList.length > 1) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: dosageField,
        reason: `${e.resourceType} had ${dosageList.length} ${dosageField} entries; ips-full carries first only`,
        summary: summarizeResource(res),
      });
    }
    const d0 = isRecord(dosageList[0]) ? dosageList[0] : undefined;
    if (d0) {
      if (Array.isArray(d0.doseAndRate)) {
        if (isRecord(d0.doseAndRate[0])) {
          const dr0 = d0.doseAndRate[0];
          const dose = extractQuantity(
            dr0.doseQuantity,
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: `${dosageField}[0].doseAndRate[0].doseQuantity` },
            ctx.clinicalUnmapped,
          );
          if (dose) item.dose = dose;

          if (isRecord(dr0.doseRange)) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: `${dosageField}[0].doseAndRate[0].doseRange`,
              reason: `${e.resourceType} doseRange not carried by ips-full Medication model`,
              ...(formatRangeText(dr0.doseRange) ? { summary: formatRangeText(dr0.doseRange) } : {}),
            });
          }
          if (isRecord(dr0.rateQuantity)) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: `${dosageField}[0].doseAndRate[0].rateQuantity`,
              reason: `${e.resourceType} rateQuantity not carried by ips-full Medication model`,
              ...(formatQuantityText(dr0.rateQuantity) ? { summary: formatQuantityText(dr0.rateQuantity) } : {}),
            });
          }
          if (isRecord(dr0.rateRange)) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: `${dosageField}[0].doseAndRate[0].rateRange`,
              reason: `${e.resourceType} rateRange not carried by ips-full Medication model`,
              ...(formatRangeText(dr0.rateRange) ? { summary: formatRangeText(dr0.rateRange) } : {}),
            });
          }
          if (isRecord(dr0.rateRatio)) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: `${dosageField}[0].doseAndRate[0].rateRatio`,
              reason: `${e.resourceType} rateRatio not carried by ips-full Medication model`,
              ...(formatRatioText(dr0.rateRatio) ? { summary: formatRatioText(dr0.rateRatio) } : {}),
            });
          }
        }
        if (d0.doseAndRate.length > 1) {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `${dosageField}[0].doseAndRate`,
            reason: `${e.resourceType} had ${d0.doseAndRate.length} doseAndRate entries; ips-full carries first only`,
            summary: summarizeResource(res),
          });
        }
      }
      const route = extractIpsConcept(
        d0.route,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: `${dosageField}[0].route` },
        ctx.clinicalUnmapped,
      );
      if (route) item.route = route;

      let rawFreq = typeof d0.text === "string" ? d0.text.trim() : "";
      if (rawFreq) {
        if (d0.asNeededBoolean === true && !/\b(as needed|prn)\b/i.test(rawFreq)) {
          rawFreq = `${rawFreq} (as needed)`;
        } else if (isRecord(d0.asNeededCodeableConcept)) {
          const prnLabel = codeableConceptLabel(d0.asNeededCodeableConcept);
          if (prnLabel && !rawFreq.toLowerCase().includes(prnLabel.toLowerCase())) {
            rawFreq = `${rawFreq} (as needed: ${prnLabel})`;
          }
        }
      } else if (d0.asNeededBoolean === true) {
        rawFreq = "as needed";
      } else if (isRecord(d0.asNeededCodeableConcept)) {
        rawFreq = codeableConceptLabel(d0.asNeededCodeableConcept) ?? "";
      } else if (isRecord(d0.timing) && isRecord(d0.timing.code)) {
        rawFreq = codeableConceptLabel(d0.timing.code) ?? "";
      }
      const freq = sanitizeLoggedText(
        rawFreq || undefined,
        512,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: `${dosageField}[0].text` },
        ctx.clinicalUnmapped,
      );
      if (freq) item.frequency = freq;
    }

    if (doseForm) item.doseForm = doseForm;

    const start = normalizeFhirDate(
      (isRecord(res.effectivePeriod) ? res.effectivePeriod.start : undefined) ??
        res.effectiveDateTime ??
        res.authoredOn,
      { stripMidnightUtc: true },
    );
    if (start) item.start = start;

    let noteText: string | undefined;
    if (Array.isArray(res.note)) {
      const parts: string[] = [];
      for (const n of res.note) {
        if (isRecord(n) && typeof n.text === "string" && n.text.trim()) {
          parts.push(n.text.trim());
        }
      }
      if (parts.length > 0) {
        noteText = sanitizeLoggedText(
          parts.join("; "),
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "note" },
          ctx.clinicalUnmapped,
        );
      }
    }
    if (!noteText && Array.isArray(res.reasonCode)) {
      const reasons: string[] = [];
      for (const rc of res.reasonCode) {
        const label = codeableConceptLabel(rc);
        if (label) reasons.push(label);
      }
      if (reasons.length > 0) {
        noteText = sanitizeLoggedText(
          `Indication: ${reasons.join(", ")}`,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "reasonCode" },
          ctx.clinicalUnmapped,
        );
      }
    }
    if (noteText) item.note = noteText;

    medications.push(item);
  }
  return medications;
}

function projectImmunizations(ctx: IpsProjectionContext): Immunization[] {
  const immunizations: Immunization[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.immunizations, (x) => x.resourceType === "Immunization")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C5] Strict status validation — never silently default missing/invalid status to "completed".
    const status = requireValidStatus(res, e.entryIndex, VALID_IMM_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [H5] Never emit a subpotent vaccine as a normal completed immunization.
    if (res.isSubpotent === true) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "isSubpotent",
        reason:
          "Immunization.isSubpotent is true (ips-full Immunization model cannot represent subpotent vaccine doses without presenting them as valid full-potency vaccinations); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    if (immunizations.length >= CAPS.immunizations) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.immunizations} immunizations`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const vaccine = extractIpsConcept(
      res.vaccineCode,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "vaccineCode" },
      ctx.clinicalUnmapped,
    );
    const date = normalizeFhirDate(res.occurrenceDateTime ?? res.occurrenceString, { stripMidnightUtc: true });
    if (!vaccine || !date) {
      ctx.skippedEntries.add(e.entryIndex);
      const datePath =
        typeof res.occurrenceString === "string" && !res.occurrenceDateTime
          ? "occurrenceString"
          : "occurrenceDateTime";
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: !vaccine ? "vaccineCode" : datePath,
        reason: !vaccine
          ? "Immunization missing vaccineCode; skipped"
          : "Immunization missing valid occurrence date; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    if (isRecord(res.statusReason)) {
      const srLabel = codeableConceptLabel(res.statusReason);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "statusReason",
        reason: "Immunization.statusReason not carried by ips-full Immunization model",
        ...(srLabel ? { summary: srLabel } : {}),
      });
    }

    const lotNumber = sanitizeLoggedText(
      res.lotNumber,
      64,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "lotNumber" },
      ctx.clinicalUnmapped,
    );
    checkResourceNotes(res, e.entryIndex, "Immunization", "Immunization", ctx.clinicalUnmapped);
    immunizations.push({
      vaccine,
      date,
      status,
      ...(lotNumber ? { lotNumber } : {}),
    });
  }
  return immunizations;
}

function projectProcedures(ctx: IpsProjectionContext): Procedure[] {
  const procedures: Procedure[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.procedures, (x) => x.resourceType === "Procedure")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C5] Strict status validation — never silently default missing/invalid status to "completed".
    const status = requireValidStatus(res, e.entryIndex, VALID_PROC_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (procedures.length >= CAPS.procedures) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.procedures} procedures`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    const date = normalizeFhirDate(
      res.performedDateTime ??
        (isRecord(res.performedPeriod) ? res.performedPeriod.start ?? res.performedPeriod.end : undefined) ??
        res.performedString,
      { stripMidnightUtc: true },
    );
    if (!code || !date) {
      ctx.skippedEntries.add(e.entryIndex);
      const datePath = isRecord(res.performedAge)
        ? "performedAge"
        : isRecord(res.performedRange)
          ? "performedRange"
          : typeof res.performedString === "string"
            ? "performedString"
            : isRecord(res.performedPeriod)
              ? "performedPeriod"
              : "performedDateTime";
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: !code ? "code" : datePath,
        reason: !code ? "Procedure missing code; skipped" : `Procedure missing valid performed date (${datePath}); skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    checkResourceNotes(res, e.entryIndex, "Procedure", "Procedure", ctx.clinicalUnmapped);
    procedures.push({ code, date, status });
  }
  return procedures;
}

function projectObservations(ctx: IpsProjectionContext): {
  results: ObservationEntry[];
  vitalSigns: ObservationEntry[];
  socialHistory: ObservationEntry[];
  pregnancy: ObservationEntry[];
} {
  const results: ObservationEntry[] = [];
  const vitalSigns: ObservationEntry[] = [];
  const socialHistory: ObservationEntry[] = [];
  const pregnancy: ObservationEntry[] = [];

  const obsBucketInfo = {
    results: { arr: results, cap: CAPS.results, sectionCode: SECTION_LOINC.results, allowCategory: true },
    vitalSigns: { arr: vitalSigns, cap: CAPS.vitalSigns, sectionCode: SECTION_LOINC.vitalSigns, allowCategory: false },
    socialHistory: { arr: socialHistory, cap: CAPS.socialHistory, sectionCode: SECTION_LOINC.socialHistory, allowCategory: false },
    pregnancy: { arr: pregnancy, cap: CAPS.pregnancy, sectionCode: SECTION_LOINC.pregnancy, allowCategory: false },
  } as const;

  // Preserve section ordering across the 4 Observation sections, then remaining Observations
  const seenObs = new Set<number>();
  const seenContainedObs = new WeakSet<FhirResource>();
  const orderedObs: Array<{ entry: IndexedBundleEntry; containerResource?: FhirResource }> = [];
  const pushObsAndMembers = (
    e: IndexedBundleEntry,
    inheritedSecCode?: string,
    containerResource?: FhirResource,
  ) => {
    if (e.resourceType !== "Observation") return;
    if (e.entryIndex >= 0) {
      if (seenObs.has(e.entryIndex)) return;
      seenObs.add(e.entryIndex);
      if (inheritedSecCode && !ctx.entrySectionLoinc.has(e.entryIndex)) {
        ctx.entrySectionLoinc.set(e.entryIndex, inheritedSecCode);
      }
    } else {
      if (seenContainedObs.has(e.resource)) return;
      seenContainedObs.add(e.resource);
    }
    orderedObs.push({ entry: e, containerResource });
    const secForChildren =
      (e.entryIndex >= 0 ? ctx.entrySectionLoinc.get(e.entryIndex) : undefined) ?? inheritedSecCode;
    if (Array.isArray(e.resource.hasMember)) {
      for (const mRef of e.resource.hasMember) {
        const member = ctx.refMap.resolve(mRef, e.resource);
        if (member && member.resourceType === "Observation") {
          pushObsAndMembers(member, secForChildren, member.entryIndex < 0 ? e.resource : undefined);
        }
      }
    }
  };

  for (const secCode of [
    SECTION_LOINC.results,
    SECTION_LOINC.vitalSigns,
    SECTION_LOINC.socialHistory,
    SECTION_LOINC.pregnancy,
  ]) {
    for (const idx of ctx.sectionOrderedIndices.get(secCode) ?? []) {
      const e = ctx.refMap.entries.find((x) => x.entryIndex === idx);
      if (e && e.resourceType === "Observation") {
        pushObsAndMembers(e, secCode);
      }
    }
  }
  for (const e of ctx.refMap.entries) {
    if (e.resourceType === "Observation") {
      pushObsAndMembers(e);
    }
  }

  // Suppress transitive members of any invalid/non-final hasMember grouper panel
  const suppressedByInvalidPanel = new WeakMap<FhirResource, { path: string; reason: string }>();
  const markSuppressedMembers = (
    panelRes: FhirResource,
    path: string,
    reason: string,
    visited = new WeakSet<FhirResource>(),
  ) => {
    if (!Array.isArray(panelRes.hasMember)) return;
    for (const mRef of panelRes.hasMember) {
      const member = ctx.refMap.resolve(mRef, panelRes);
      if (!member || member.resourceType !== "Observation") continue;
      if (visited.has(member.resource)) continue;
      visited.add(member.resource);
      if (!suppressedByInvalidPanel.has(member.resource)) {
        suppressedByInvalidPanel.set(member.resource, { path, reason });
      }
      markSuppressedMembers(member.resource, path, reason, visited);
    }
  };
  for (const { entry: obsEntry, containerResource } of orderedObs) {
    const res = obsEntry.resource;
    if (!Array.isArray(res.hasMember) || res.hasMember.length === 0) continue;
    const statusOk = res.status === "final";
    const subjectOk = isResourceSubjectValid(res, ctx.refMap, ctx.scope, containerResource);
    if (!statusOk || !subjectOk) {
      const actualStatus =
        typeof res.status === "string" && res.status.trim() ? `"${res.status.trim()}"` : "missing";
      const path = !statusOk ? "status" : "subject";
      const reason = !statusOk
        ? `Member of excluded grouper Observation (parent Observation.status is ${actualStatus}; ips-full hardcodes status: 'final'); excluded rather than emitting member as final`
        : "Member of excluded grouper Observation with missing or unverifiable subject; excluded";
      markSuppressedMembers(res, path, reason);
    }
  }

  for (const { entry: e, containerResource } of orderedObs) {
    const res = e.resource;

    const panelSuppression = suppressedByInvalidPanel.get(res);
    if (panelSuppression) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: panelSuppression.path,
        reason: panelSuppression.reason,
        summary: summarizeResource(res),
      });
      continue;
    }

    const subjectOk = checkResourceSubject(
      res,
      e.entryIndex,
      ctx.refMap,
      ctx.scope,
      ctx.clinicalUnmapped,
      containerResource,
    );
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "ips-full", ctx.clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    const bucketKey = classifyObservationSection(
      res,
      e.entryIndex >= 0 ? ctx.entrySectionLoinc.get(e.entryIndex) : undefined,
    );
    const bucket = obsBucketInfo[bucketKey];

    // Check whether this Observation is a pure `hasMember` panel grouper
    const hasMemberArr = Array.isArray(res.hasMember) ? res.hasMember : [];
    let resolvedMemberCount = 0;
    let unresolvedMemberCount = 0;
    for (const mRef of hasMemberArr) {
      const member = ctx.refMap.resolve(mRef, res);
      if (member && member.resourceType === "Observation") {
        resolvedMemberCount++;
      } else {
        unresolvedMemberCount++;
      }
    }
    if (unresolvedMemberCount > 0) {
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "hasMember",
        reason: `${unresolvedMemberCount} Observation.hasMember reference(s) could not be resolved in Bundle`,
        summary: summarizeResource(res),
      });
    }

    const hasRepresentableValue =
      res.valueQuantity !== undefined ||
      res.valueCodeableConcept !== undefined ||
      res.valueString !== undefined ||
      res.valueBoolean !== undefined ||
      res.valueInteger !== undefined ||
      res.valueDateTime !== undefined ||
      res.valueTime !== undefined ||
      res.valuePeriod !== undefined ||
      res.valueRange !== undefined ||
      res.valueRatio !== undefined ||
      (Array.isArray(res.component) && res.component.length > 0);

    const hasDirectValue =
      hasRepresentableValue ||
      res.dataAbsentReason !== undefined ||
      res.valueSampledData !== undefined ||
      res.valueAttachment !== undefined;

    if (
      resolvedMemberCount > 0 &&
      unresolvedMemberCount === 0 &&
      !hasDirectValue &&
      res.interpretation === undefined
    ) {
      if (e.entryIndex >= 0) {
        ctx.mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
      }
      checkResourceNotes(res, e.entryIndex, "Observation", "ObservationEntry", ctx.clinicalUnmapped);
      ctx.structuralIgnored.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: "Observation",
        path: "hasMember",
        reason: "Panel grouper Observation flattened to its hasMember observations",
      });
      continue;
    }

    // [H5] Never silently emit dataAbsentReason as valueCodeableConcept; exclude unrepresentable value-only Observations.
    if (!hasRepresentableValue) {
      if (isRecord(res.dataAbsentReason)) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        const darLabel = codeableConceptLabel(res.dataAbsentReason);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "dataAbsentReason",
          reason:
            "Observation carries dataAbsentReason instead of a result value (ips-full ObservationEntry cannot represent dataAbsentReason without coercing it to valueCodeableConcept); excluded",
          summary: darLabel ? `${codeableConceptLabel(res.code) ?? "Observation"}: ${darLabel}` : summarizeResource(res),
        });
        continue;
      }
      if (isRecord(res.valueSampledData)) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "valueSampledData",
          reason: "Observation.valueSampledData not carried by ips-full ObservationEntry model; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (isRecord(res.valueAttachment)) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "valueAttachment",
          reason: "Observation.valueAttachment not carried by ips-full ObservationEntry model; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
    }

    if (bucket.arr.length >= bucket.cap) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${bucket.cap} entries in ${bucketKey}`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "code",
        reason: "Observation missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    let date = normalizeFhirDate(
      res.effectiveDateTime ??
        (isRecord(res.effectivePeriod) ? res.effectivePeriod.start ?? res.effectivePeriod.end : undefined) ??
        res.effectiveInstant ??
        res.issued,
      { stripMidnightUtc: true },
    );
    if (!date) {
      date = ctx.summaryDate;
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "effectiveDateTime",
        reason: "Observation missing effective date; defaulted to summary date",
        summary: summarizeResource(res),
      });
    }

    if (e.entryIndex >= 0) {
      ctx.mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
      markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
    }

    const obs: ObservationEntry = { code, date };
    const hasQtyComparator =
      isRecord(res.valueQuantity) &&
      typeof res.valueQuantity.comparator === "string" &&
      res.valueQuantity.comparator.trim().length > 0;

    if (hasQtyComparator) {
      const formatted = formatQuantityText(res.valueQuantity);
      const vs = sanitizeLoggedText(
        formatted,
        512,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueQuantity" },
        ctx.clinicalUnmapped,
      );
      if (vs) {
        obs.valueString = vs;
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "valueQuantity.comparator",
          reason: "Observation valueQuantity comparator preserved as valueString to avoid losing inequality sign",
          summary: vs,
        });
      }
    } else {
      const vq = extractQuantity(
        res.valueQuantity,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueQuantity" },
        ctx.clinicalUnmapped,
      );
      if (vq) {
        obs.valueQuantity = vq;
      } else if (res.valueCodeableConcept) {
        const vcc = extractIpsConcept(
          res.valueCodeableConcept,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueCodeableConcept" },
          ctx.clinicalUnmapped,
        );
        if (vcc) obs.valueCodeableConcept = vcc;
      } else if (typeof res.valueString === "string") {
        const vs = sanitizeLoggedText(
          res.valueString,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueString" },
          ctx.clinicalUnmapped,
        );
        if (vs) obs.valueString = vs;
      } else if (typeof res.valueBoolean === "boolean") {
        obs.valueString = String(res.valueBoolean);
      } else if (typeof res.valueInteger === "number" && Number.isFinite(res.valueInteger)) {
        obs.valueString = String(res.valueInteger);
      } else if (typeof res.valueDateTime === "string") {
        const vs = sanitizeLoggedText(
          res.valueDateTime,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueDateTime" },
          ctx.clinicalUnmapped,
        );
        if (vs) obs.valueString = vs;
      } else if (typeof res.valueTime === "string") {
        const vs = sanitizeLoggedText(
          res.valueTime,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueTime" },
          ctx.clinicalUnmapped,
        );
        if (vs) obs.valueString = vs;
      } else if (isRecord(res.valuePeriod)) {
        const pStr = [res.valuePeriod.start, res.valuePeriod.end]
          .filter((x) => typeof x === "string" && x.trim())
          .join(" – ");
        const vs = sanitizeLoggedText(
          pStr,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valuePeriod" },
          ctx.clinicalUnmapped,
        );
        if (vs) obs.valueString = vs;
      } else if (isRecord(res.valueRange)) {
        const rStr = formatRangeText(res.valueRange);
        const vs = sanitizeLoggedText(
          rStr,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueRange" },
          ctx.clinicalUnmapped,
        );
        if (vs) obs.valueString = vs;
      } else if (isRecord(res.valueRatio)) {
        const vs = sanitizeLoggedText(
          formatRatioText(res.valueRatio),
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueRatio" },
          ctx.clinicalUnmapped,
        );
        if (vs) obs.valueString = vs;
      } else if (Array.isArray(res.component) && res.component.length > 0) {
        const flattened = formatComponentsToString(
          res.component,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "component" },
          ctx.clinicalUnmapped,
        );
        if (flattened) {
          obs.valueString = flattened;
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "component",
            reason: "Multi-component Observation flattened to valueString",
            summary: `${codeableConceptLabel(res.code) ?? "Observation"}: ${flattened}`,
          });
        }
      }
    }

    if (isRecord(res.dataAbsentReason)) {
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "dataAbsentReason",
        reason: "Observation.dataAbsentReason not carried by ips-full ObservationEntry model",
        ...(codeableConceptLabel(res.dataAbsentReason) ? { summary: codeableConceptLabel(res.dataAbsentReason) } : {}),
      });
    }

    const interp = extractInterpretation(
      res.interpretation,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "interpretation" },
      ctx.clinicalUnmapped,
    );
    if (interp) obs.interpretation = interp;

    if (bucket.allowCategory) {
      const cat = extractResultCategory(
        res.category,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "category" },
        ctx.clinicalUnmapped,
      );
      if (cat) obs.category = cat;
    }

    const rrSummary = formatReferenceRanges(res.referenceRange);
    if (rrSummary) {
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "referenceRange",
        reason: "Observation referenceRange not carried by ips-full ObservationEntry model",
        summary: rrSummary,
      });
    }
    checkResourceNotes(res, e.entryIndex, "Observation", "ObservationEntry", ctx.clinicalUnmapped);

    bucket.arr.push(obs);
  }

  return { results, vitalSigns, socialHistory, pregnancy };
}

function projectDevices(ctx: IpsProjectionContext): MedicalDevice[] {
  const checkDeviceIdentifiers = (devRes: FhirResource, devEntryIndex: number) => {
    if (Array.isArray(devRes.udiCarrier) && devRes.udiCarrier.length > 0) {
      const udis = devRes.udiCarrier
        .map((u) =>
          isRecord(u)
            ? sanitizeText(u.carrierHRF ?? u.deviceIdentifier ?? u.carrierAIDC, { maxBytes: 120 })
            : undefined,
        )
        .filter(Boolean)
        .join("; ");
      ctx.clinicalUnmapped.push({
        ...(devEntryIndex >= 0 ? { entryIndex: devEntryIndex } : {}),
        resourceType: "Device",
        path: "udiCarrier",
        reason: "Device UDI carrier not carried by ips-full MedicalDevice model",
        ...(udis ? { summary: udis } : {}),
      });
    }
    if (typeof devRes.serialNumber === "string" && devRes.serialNumber.trim()) {
      ctx.clinicalUnmapped.push({
        ...(devEntryIndex >= 0 ? { entryIndex: devEntryIndex } : {}),
        resourceType: "Device",
        path: "serialNumber",
        reason: "Device serialNumber not carried by ips-full MedicalDevice model",
        summary: truncateUtf8(devRes.serialNumber.trim(), 80),
      });
    }
  };

  const extractDeviceConcept = (devRes: FhirResource, devEntryIndex: number): CodeableConcept | undefined => {
    let code = extractIpsConcept(
      devRes.type,
      { entryIndex: devEntryIndex, resourceType: "Device", path: "type" },
      ctx.clinicalUnmapped,
    );
    if (!code && Array.isArray(devRes.deviceName) && isRecord(devRes.deviceName[0])) {
      const dn = sanitizeLoggedText(
        devRes.deviceName[0].name,
        512,
        { entryIndex: devEntryIndex, resourceType: "Device", path: "deviceName[0].name" },
        ctx.clinicalUnmapped,
      );
      if (dn) code = { text: dn };
    }
    if (!code) {
      const mfgModel = [devRes.manufacturer, devRes.modelNumber]
        .filter((x) => typeof x === "string" && x.trim())
        .join(" ");
      const fallback = sanitizeLoggedText(
        mfgModel || undefined,
        512,
        { entryIndex: devEntryIndex, resourceType: "Device", path: "manufacturer" },
        ctx.clinicalUnmapped,
      );
      if (fallback) code = { text: fallback };
    }
    return code;
  };

  const devices: MedicalDevice[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.devices, (x) => x.resourceType === "DeviceUseStatement")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C5] Strict status validation — never silently default missing/invalid status to "active".
    const status = requireValidStatus(res, e.entryIndex, VALID_DEVICE_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (devices.length >= CAPS.devices) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.devices} devices`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const devEntry = ctx.refMap.resolve(res.device, res);
    let code: CodeableConcept | undefined;
    if (devEntry && devEntry.resourceType === "Device") {
      if (devEntry.entryIndex >= 0) {
        ctx.mappedEntries.add(devEntry.entryIndex);
        checkResourceNarrative(devEntry.resource, devEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(devEntry.resource, devEntry.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(
          devEntry.resource,
          ctx.refMap,
          ctx.mappedEntries,
          ctx.clinicalUnmapped,
          ctx.structuralIgnored,
        );
      }
      code = extractDeviceConcept(devEntry.resource, devEntry.entryIndex);
      checkDeviceIdentifiers(devEntry.resource, devEntry.entryIndex);
    } else if (isRecord(res.device)) {
      const disp = sanitizeLoggedText(
        res.device.display,
        512,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "device.display" },
        ctx.clinicalUnmapped,
      );
      if (disp) code = { text: disp };
    }
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "device",
        reason: "DeviceUseStatement missing resolvable Device.type; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const start = normalizeFhirDate(
      (isRecord(res.timingPeriod) ? res.timingPeriod.start : undefined) ??
        res.timingDateTime ??
        res.recordedOn,
      { stripMidnightUtc: true },
    );
    checkResourceNotes(res, e.entryIndex, "DeviceUseStatement", "MedicalDevice", ctx.clinicalUnmapped);
    devices.push({ code, status, ...(start ? { start } : {}) });
  }

  // Standalone Device resources (not already referenced by a DeviceUseStatement or Composition.author)
  for (const e of ctx.refMap.entries) {
    if (e.resourceType !== "Device" || ctx.mappedEntries.has(e.entryIndex)) continue;

    // [C5] Standalone Device MUST verify patient attribution AND status: "active" before synthesizing an active MedicalDevice.
    const subjectOk = checkResourceSubject(e.resource, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped);
    const statusOk = checkExactStatus(e.resource, e.entryIndex, "status", "active", "ips-full", ctx.clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (devices.length >= CAPS.devices) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.devices} devices`,
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    const code = extractDeviceConcept(e.resource, e.entryIndex);
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "type",
        reason: "Device missing type/deviceName; skipped",
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(e.resource, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(e.resource, e.entryIndex, ctx.structuralIgnored);
    checkDeviceIdentifiers(e.resource, e.entryIndex);
    devices.push({ code, status: "active" });
  }

  return devices;
}

function hasDenyProvision(prov: unknown): boolean {
  if (!isRecord(prov)) return false;
  if (typeof prov.type === "string" && prov.type.trim().toLowerCase() === "deny") return true;
  if (Array.isArray(prov.provision)) {
    return prov.provision.some((child) => hasDenyProvision(child));
  }
  return false;
}

function projectAdvanceDirectives(ctx: IpsProjectionContext): AdvanceDirective[] {
  const advanceDirectives: AdvanceDirective[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.advanceDirectives, (x) => x.resourceType === "Consent")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C5] Strict status validation — never silently default missing/invalid status to "active".
    const status = requireValidStatus(res, e.entryIndex, VALID_CONSENT_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [H5] Never strip Consent.provision.type === "deny" (exclusion protects explicit refusals).
    if (hasDenyProvision(res.provision)) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "provision.type",
        reason:
          'Consent.provision.type is "deny" (ips-full AdvanceDirective cannot represent explicit denial provisions without stripping the refusal); excluded',
        summary: summarizeResource(res),
      });
      continue;
    }

    if (advanceDirectives.length >= CAPS.advanceDirectives) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.advanceDirectives} advance directives`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code =
      (Array.isArray(res.category)
        ? extractIpsConcept(
            res.category[0],
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "category[0]" },
            ctx.clinicalUnmapped,
          )
        : undefined) ??
      extractIpsConcept(
        res.scope,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "scope" },
        ctx.clinicalUnmapped,
      ) ?? { text: "Advance Directive" };

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    if (isRecord(res.provision)) {
      if (typeof res.provision.type === "string" && res.provision.type.trim()) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "provision.type",
          reason: `Consent.provision.type ("${res.provision.type.trim()}") not carried by ips-full AdvanceDirective model`,
          summary: summarizeResource(res),
        });
      }
      if ((Array.isArray(res.provision.code) && res.provision.code.length > 0) || isRecord(res.provision.code)) {
        const labels = (Array.isArray(res.provision.code) ? res.provision.code : [res.provision.code])
          .map((c) => codeableConceptLabel(c))
          .filter(Boolean)
          .join(", ");
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "provision.code",
          reason: "Consent.provision.code not carried by ips-full AdvanceDirective model",
          ...(labels ? { summary: labels } : {}),
        });
      }
      if ((Array.isArray(res.provision.action) && res.provision.action.length > 0) || isRecord(res.provision.action)) {
        const labels = (Array.isArray(res.provision.action) ? res.provision.action : [res.provision.action])
          .map((a) => codeableConceptLabel(a))
          .filter(Boolean)
          .join(", ");
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "provision.action",
          reason: "Consent.provision.action not carried by ips-full AdvanceDirective model",
          ...(labels ? { summary: labels } : {}),
        });
      }
    }

    const date = normalizeFhirDate(res.dateTime, { stripMidnightUtc: true });
    const note = sanitizeLoggedText(
      (isRecord(res.policyRule) ? res.policyRule.text ?? codeableConceptLabel(res.policyRule) : undefined) ??
        (isRecord(res.provision) ? res.provision.text : undefined),
      512,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "policyRule" },
      ctx.clinicalUnmapped,
    );
    advanceDirectives.push({
      code,
      status,
      ...(date ? { date } : {}),
      ...(note ? { note } : {}),
    });
  }
  return advanceDirectives;
}

function projectAlerts(ctx: IpsProjectionContext): Alert[] {
  const alerts: Alert[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.alerts, (x) => x.resourceType === "Flag")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C5] Strict status validation — never silently default missing/invalid status to "active".
    const status = requireValidStatus(res, e.entryIndex, VALID_FLAG_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (alerts.length >= CAPS.alerts) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.alerts} alerts`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Flag missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const start = normalizeFhirDate(isRecord(res.period) ? res.period.start : undefined, {
      stripMidnightUtc: true,
    });
    alerts.push({ code, status, ...(start ? { start } : {}) });
  }
  return alerts;
}

function sweepUnmappedEntries(ctx: IpsProjectionContext): void {
  for (const e of ctx.refMap.entries) {
    if (ctx.mappedEntries.has(e.entryIndex) || ctx.skippedEntries.has(e.entryIndex)) continue;
    checkResourceNarrative(e.resource, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    ctx.clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by ips-full compact model`,
      summary: summarizeResource(e.resource),
    });
  }
}

export function canProjectIpsBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }

  const refMap = buildBundleRefMap(bundle);
  if (refMap.entries.length === 0) return 0;

  const compEntry =
    refMap.entries.find((e) => isIpsComposition(e.resource)) ??
    refMap.entries.find((e) => e.resourceType === "Composition");
  const compSubject = compEntry ? refMap.resolve(compEntry.resource.subject, compEntry.resource) : undefined;
  const primaryPatient = compSubject ?? refMap.entries.find((e) => e.resourceType === "Patient");

  const scope = validateSinglePatientScope(refMap, primaryPatient);
  if (!scope.ok) return 0;

  if (compEntry) {
    if (compEntry.resource.status !== "final") return 0;
    if (!isResourceSubjectValid(compEntry.resource, refMap, scope)) return 0;
  }

  let hasIpsComp = false;
  let hasAnyComp = false;
  let hasPatient = false;
  const clinicalTypes = new Set<string>();
  let obsCount = 0;
  let singleDomainObsCount = 0;

  for (const e of refMap.entries) {
    if (isIpsComposition(e.resource)) {
      hasIpsComp = true;
      hasAnyComp = true;
    } else if (e.resourceType === "Composition") {
      hasAnyComp = true;
    } else if (e.resourceType === "Patient") {
      hasPatient = true;
    } else if (IPS_CLINICAL_TYPES.has(e.resourceType)) {
      clinicalTypes.add(e.resourceType);
    } else if (e.resourceType === "Observation") {
      obsCount++;
      const isSingleDomain =
        hasCoding(e.resource.code, SINGLE_DOMAIN_OBS_CODES) ||
        (Array.isArray(e.resource.component) &&
          e.resource.component.some((c) => isRecord(c) && hasCoding(c.code, ["8480-6", "8462-4"])));
      if (isSingleDomain) singleDomainObsCount++;
    }
  }

  if (hasIpsComp) {
    return bundle.type === "document" && hasPatient ? 95 : 90;
  }
  if (hasAnyComp && bundle.type === "document" && hasPatient && clinicalTypes.size >= 1) {
    return 85;
  }

  // Reject single-domain CGM or BP-only collection bundles (no Composition, no non-Observation clinical IPS types).
  if (!hasAnyComp && clinicalTypes.size === 0 && obsCount > 0 && singleDomainObsCount === obsCount) {
    return 0;
  }

  if (hasPatient && clinicalTypes.size >= 2) {
    return 70;
  }
  if (hasPatient && clinicalTypes.size === 1) {
    return 55;
  }
  return 0;
}

export function fromBundle(bundle: unknown): FromBundleResult<IpsFullModel> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const refMap = buildBundleRefMap(bundle);
  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;

  // 1. Composition & single-patient / status safety checks
  const compEntry =
    refMap.entries.find((e) => isIpsComposition(e.resource)) ??
    refMap.entries.find((e) => e.resourceType === "Composition");
  const compSubject = compEntry ? refMap.resolve(compEntry.resource.subject, compEntry.resource) : undefined;
  const primaryPatient = compSubject ?? refMap.entries.find((e) => e.resourceType === "Patient");

  const scope = validateSinglePatientScope(refMap, primaryPatient);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  if (compEntry) {
    if (compEntry.resource.status !== "final") {
      const actual =
        typeof compEntry.resource.status === "string" && compEntry.resource.status.trim()
          ? `"${compEntry.resource.status.trim()}"`
          : "missing";
      throw new Error(
        `Composition.status is ${actual} (ips-full hardcodes Composition.status: 'final' and cannot represent non-final summaries without altering clinical meaning)`,
      );
    }
    if (!isResourceSubjectValid(compEntry.resource, refMap, scope)) {
      throw new Error(
        "Composition.subject is missing or unverifiable in a single-patient Bundle; cannot safely attribute Composition to Patient",
      );
    }
  }

  const ctx: IpsProjectionContext = {
    refMap,
    scope,
    clinicalUnmapped: [],
    structuralIgnored: [],
    mappedEntries: new Set<number>(),
    skippedEntries: new Set<number>(),
    entrySectionLoinc: new Map<number, string>(),
    sectionOrderedIndices: new Map<string, number[]>(),
    summaryDate: "1970-01-01",
  };

  indexCompositionSections(ctx, compEntry);
  ctx.summaryDate = extractSummaryDate(ctx, bundle, compEntry);

  const patient = extractIpsPatient(ctx);
  const { author, custodian } = extractAuthorAndCustodian(ctx, compEntry);
  const allergies = projectAllergies(ctx);
  const problems = projectProblems(ctx);
  const medications = projectMedications(ctx);
  const immunizations = projectImmunizations(ctx);
  const procedures = projectProcedures(ctx);
  const { results, vitalSigns, socialHistory, pregnancy } = projectObservations(ctx);
  const devices = projectDevices(ctx);
  const advanceDirectives = projectAdvanceDirectives(ctx);
  const alerts = projectAlerts(ctx);

  sweepUnmappedEntries(ctx);

  const model: IpsClinicalModel = {
    patient,
    author,
    ...(custodian ? { custodian } : {}),
    date: ctx.summaryDate,
    ...(problems.length > 0 ? { problems } : {}),
    ...(allergies.length > 0 ? { allergies } : {}),
    ...(medications.length > 0 ? { medications } : {}),
    ...(immunizations.length > 0 ? { immunizations } : {}),
    ...(procedures.length > 0 ? { procedures } : {}),
    ...(results.length > 0 ? { results } : {}),
    ...(vitalSigns.length > 0 ? { vitalSigns } : {}),
    ...(devices.length > 0 ? { devices } : {}),
    ...(socialHistory.length > 0 ? { socialHistory } : {}),
    ...(pregnancy.length > 0 ? { pregnancy } : {}),
    ...(advanceDirectives.length > 0 ? { advanceDirectives } : {}),
    ...(alerts.length > 0 ? { alerts } : {}),
  };

  return {
    codecName: "ips-full",
    igLabel: "HL7 FHIR R4 International Patient Summary (IPS 2.0.1)",
    model,
    clinicalUnmapped: ctx.clinicalUnmapped,
    structuralIgnored: ctx.structuralIgnored,
    sourceEntries,
    mappedEntries: ctx.mappedEntries.size,
  };
}

export const IPS_FROM_BUNDLE: FromBundleProcessor<IpsFullModel> = {
  codecName: "ips-full",
  igLabel: "HL7 FHIR R4 International Patient Summary (IPS 2.0.1)",
  canProject: canProjectIpsBundle,
  fromBundle,
};
