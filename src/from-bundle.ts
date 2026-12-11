// Shared sender-side FHIR Bundle -> compact codec model projection contract and pure helpers.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero side effects,
// and never mutates input Bundle objects.

import {
  prepareBundle,
  type MerklePrepareCapable,
  type PrepareBundleOptions,
  type PrepareBundleResult,
  type PreparePolicy,
  type ThinningChangeItem,
  type ThinningReport,
} from "./prepare.ts";

export {
  prepareBundle as prepareBundleForMerkle,
  type PreparePolicy,
  type PrepareBundleOptions,
  type PrepareBundleResult,
  type ThinningReport,
  type ThinningChangeItem,
};

/** Clinical content present in the source Bundle that the target compact model cannot represent. */
export interface FromBundleUnmappedItem {
  entryIndex?: number;
  resourceType: string;
  path?: string;
  reason: string;
  summary?: string;
}

/** Non-clinical structural, metadata, or re-synthesized content intentionally omitted during projection. */
export interface FromBundleIgnoredItem {
  entryIndex?: number;
  resourceType: string;
  path?: string;
  reason: string;
}

/** Result of projecting a FHIR R4 Bundle into a codec's typed compact model `M`. */
export interface FromBundleResult<M> {
  codecName: string;
  igLabel: string;
  model: M;
  clinicalUnmapped: FromBundleUnmappedItem[];
  structuralIgnored: FromBundleIgnoredItem[];
  sourceEntries: number;
  mappedEntries: number;
}

/** IG-aware FHIR Bundle -> codec model projector implemented per domain codec. */
export interface FromBundleProcessor<M> {
  readonly codecName: string;
  readonly igLabel: string;
  /** Returns 0 if bundle does not match this IG, or 1..100 match confidence. Never relies solely on meta.profile! */
  canProject(bundle: unknown): number;
  fromBundle(bundle: unknown): FromBundleResult<M>;
}

/** Generic JSON object representing a FHIR resource. */
export type FhirResource = Record<string, unknown>;

/** Indexed Bundle entry paired with its zero-based position in `Bundle.entry[]` (`-1` for contained resources). */
export interface IndexedBundleEntry {
  entryIndex: number;
  fullUrl?: string;
  resource: FhirResource;
  resourceType: string;
  id?: string;
}

/** Reference lookup index built from a FHIR Bundle without mutating the source object. */
export interface BundleRefMap {
  entries: IndexedBundleEntry[];
  byFullUrl: Map<string, IndexedBundleEntry>;
  byTypeId: Map<string, IndexedBundleEntry>;
  byId: Map<string, IndexedBundleEntry>;
  resolve(ref: unknown, containerResource?: FhirResource): IndexedBundleEntry | undefined;
}

/** Minimal FHIR Coding shape shared across codec models. */
export interface CompactCoding {
  system?: string;
  code?: string;
  display?: string;
}

/** Minimal FHIR CodeableConcept shape shared across codec models. */
export interface CompactCodeableConcept {
  coding?: CompactCoding[];
  text?: string;
}

/** Parsed ISO 8601 / FHIR timestamp with UTC epoch seconds and explicit offset metadata. */
export interface ParsedFhirTimestamp {
  utcSeconds: number;
  offsetMinutes: number;
  offsetString: string;
  hasExplicitOffset: boolean;
  hasSeconds: boolean;
  second: number;
  year: number;
}

const TEXT_ENCODER = new TextEncoder();

export const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
export const NARRATIVE_LINK_EXT_URL = "http://hl7.org/fhir/StructureDefinition/narrativeLink";

/**
 * Official HL7 FHIR narrative statuses (`http://hl7.org/fhir/narrative-status`, R4 & R5)
 * whose XHTML is entirely auto-generated from structured elements (+ extensions) and carries
 * no unrepresented clinician prose.
 */
export const AUTO_GENERATED_NARRATIVE_STATUSES: ReadonlySet<string> = new Set(["generated", "extensions"]);

/**
 * Default set of safety-critical FHIR extension URLs whose silent omission would alter,
 * negate, qualify, or revoke clinical meaning (checked fail-closed by `checkSafetyExtensions`).
 */
export const DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS: ReadonlySet<string> = new Set([
  "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
  "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
  "http://hl7.org/fhir/StructureDefinition/allergyintolerance-certainty",
  "http://hl7.org/fhir/StructureDefinition/allergyintolerance-reasonRefuted",
  "http://hl7.org/fhir/StructureDefinition/request-doNotPerform",
  "http://hl7.org/fhir/us/qicore/StructureDefinition/qicore-notDone",
  "http://hl7.org/fhir/us/qicore/StructureDefinition/qicore-notDoneReason",
]);

/** Clinical resource types whose subject/patient ownership is verified by single-patient domain codecs. */
export const CLINICAL_SUBJECT_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  "Observation",
  "Goal",
  "Condition",
  "AllergyIntolerance",
  "MedicationStatement",
  "MedicationRequest",
  "Immunization",
  "Procedure",
  "DeviceUseStatement",
  "Consent",
  "Flag",
  "Composition",
]);

/** Validated single-patient scope metadata for a FHIR Bundle. */
export interface SinglePatientScopeOk {
  ok: true;
  primaryPatient?: IndexedBundleEntry;
  subjectKey?: string;
}

/** Result of checking whether a FHIR Bundle is strictly single-patient scoped. */
export type SinglePatientScopeResult =
  | SinglePatientScopeOk
  | {
      ok: false;
      reason: string;
    };

/** Type guard for plain JSON objects. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Type guard checking whether `value` looks like a FHIR R4 `Bundle`. */
export function isFhirBundle(value: unknown): value is FhirResource {
  return isRecord(value) && value.resourceType === "Bundle";
}

/** Computes UTF-8 byte length of a string (browser-safe). */
export function utf8ByteLength(value: string): number {
  return TEXT_ENCODER.encode(value).length;
}

/** Truncates a string so its UTF-8 encoding does not exceed `maxBytes` without splitting surrogate pairs. */
export function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  let out = "";
  let bytes = 0;
  for (const ch of value) {
    const len = utf8ByteLength(ch);
    if (bytes + len > maxBytes) break;
    out += ch;
    bytes += len;
  }
  return out;
}

/**
 * Sanitizes a free-text string for compact codec models:
 * - removes NUL bytes (`0x00`)
 * - optionally replaces/removes ASCII control characters (`< 0x20` or `0x7F`)
 * - trims whitespace and truncates cleanly to `maxBytes` UTF-8 bytes
 * Returns `undefined` if empty.
 */
export function sanitizeText(
  value: unknown,
  opts?: { maxBytes?: number; stripControlChars?: boolean },
): string | undefined {
  if (typeof value !== "string") return undefined;
  let cleaned = value.replace(/\u0000/g, "");
  if (opts?.stripControlChars) {
    cleaned = cleaned.replace(/[\u0001-\u001f\u007f]+/g, " ");
  }
  cleaned = cleaned.trim();
  if (cleaned.length === 0) return undefined;
  if (opts?.maxBytes !== undefined) {
    cleaned = truncateUtf8(cleaned, opts.maxBytes).trim();
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Strips XHTML tags and decodes common entities into a compact plain-text preview. */
export function stripHtmlToText(html: string, maxChars = 140): string {
  const withoutTags = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const decoded = withoutTags
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
  const collapsed = decoded.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Builds a non-mutating reference lookup map from a FHIR `Bundle` supporting:
 * - exact `fullUrl` (`urn:uuid:...`, `resource:0`, absolute URLs)
 * - relative `ResourceType/id` references
 * - absolute URL references whose trailing two path segments match `ResourceType/id`
 * - contained `#id` references when `containerResource` is supplied to `resolve()`
 */
export function buildBundleRefMap(bundle: unknown): BundleRefMap {
  const entries: IndexedBundleEntry[] = [];
  const byFullUrl = new Map<string, IndexedBundleEntry>();
  const byTypeId = new Map<string, IndexedBundleEntry>();
  const byId = new Map<string, IndexedBundleEntry>();
  const duplicateIds = new Set<string>();

  if (isFhirBundle(bundle) && Array.isArray(bundle.entry)) {
    for (let i = 0; i < bundle.entry.length; i++) {
      const rawEntry = bundle.entry[i];
      if (!isRecord(rawEntry) || !isRecord(rawEntry.resource)) continue;
      const resource = rawEntry.resource;
      const resourceType = typeof resource.resourceType === "string" ? resource.resourceType : "";
      if (!resourceType) continue;
      const fullUrl = typeof rawEntry.fullUrl === "string" && rawEntry.fullUrl.trim() ? rawEntry.fullUrl.trim() : undefined;
      const id = typeof resource.id === "string" && resource.id.trim() ? resource.id.trim() : undefined;

      const indexed: IndexedBundleEntry = {
        entryIndex: i,
        fullUrl,
        resource,
        resourceType,
        id,
      };
      entries.push(indexed);

      if (fullUrl && !byFullUrl.has(fullUrl)) {
        byFullUrl.set(fullUrl, indexed);
      }
      if (id) {
        const typeId = `${resourceType}/${id}`;
        if (!byTypeId.has(typeId)) {
          byTypeId.set(typeId, indexed);
        }
        if (byId.has(id)) {
          duplicateIds.add(id);
        } else {
          byId.set(id, indexed);
        }
      }
      // Also index ResourceType/id extracted from an HTTP(S) fullUrl if id was absent on resource.
      if (fullUrl && !fullUrl.startsWith("urn:") && !fullUrl.startsWith("resource:")) {
        const match = fullUrl.match(/\/([A-Z][A-Za-z0-9]+)\/([^/?#]+)(?:[?#].*)?$/);
        if (match) {
          const derivedTypeId = `${match[1]}/${match[2]}`;
          if (!byTypeId.has(derivedTypeId)) {
            byTypeId.set(derivedTypeId, indexed);
          }
        }
      }
    }
  }

  for (const dup of duplicateIds) {
    byId.delete(dup);
  }

  const resolve = (ref: unknown, containerResource?: FhirResource): IndexedBundleEntry | undefined => {
    let refStr: string | undefined;
    if (typeof ref === "string") {
      refStr = ref.trim();
    } else if (isRecord(ref) && typeof ref.reference === "string") {
      refStr = ref.reference.trim();
    }
    if (!refStr) return undefined;

    // 1. Contained reference `#id`
    if (refStr.startsWith("#")) {
      const targetId = refStr.slice(1);
      if (targetId && containerResource && Array.isArray(containerResource.contained)) {
        for (const item of containerResource.contained) {
          if (isRecord(item) && item.id === targetId && typeof item.resourceType === "string") {
            return {
              entryIndex: -1,
              fullUrl: refStr,
              resource: item,
              resourceType: item.resourceType,
              id: targetId,
            };
          }
        }
      }
      return undefined;
    }

    // 2. Exact fullUrl match
    const exact = byFullUrl.get(refStr);
    if (exact) return exact;

    // 3. Direct ResourceType/id match
    const byRel = byTypeId.get(refStr);
    if (byRel) return byRel;

    // 4. Trailing ResourceType/id from an absolute URL or versioned reference
    const strippedHistory = refStr.replace(/\/_history\/[^/?#]+$/, "");
    const tailMatch = strippedHistory.match(/(?:^|\/)([A-Z][A-Za-z0-9]+)\/([^/?#]+)(?:[?#].*)?$/);
    if (tailMatch) {
      const hit = byTypeId.get(`${tailMatch[1]}/${tailMatch[2]}`);
      if (hit) return hit;
    }

    // 5. Unique bare id fallback
    return byId.get(refStr);
  };

  return { entries, byFullUrl, byTypeId, byId, resolve };
}

/**
 * Inspects a FHIR Narrative object (`{ status?, div? }`) per official
 * `http://hl7.org/fhir/narrative-status` (R4 & R5) and classifies it:
 * - `status: "generated"`, `"extensions"`, or `"empty"` -> `structuralIgnored`
 * - `status: "additional"` or missing/unknown status with non-empty text -> `clinicalUnmapped`
 */
export function checkNarrativeObject(
  narrative: unknown,
  resourceType: string,
  entryIndex: number | undefined,
  path: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): void {
  if (!isRecord(narrative)) return;
  const rawDiv = typeof narrative.div === "string" ? narrative.div.trim() : "";
  if (!rawDiv) return;

  const status = typeof narrative.status === "string" ? narrative.status.trim() : "";
  if (AUTO_GENERATED_NARRATIVE_STATUSES.has(status) || status === "empty") {
    structuralIgnored.push({
      ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
      resourceType,
      path,
      reason:
        status === "empty"
          ? "Empty narrative ignored (re-synthesized by viewer)"
          : status === "extensions"
            ? "Extension-generated narrative ignored (status: extensions; derived from structured elements and extensions)"
            : "Generated narrative ignored (re-synthesized by viewer)",
    });
    return;
  }

  const preview = stripHtmlToText(rawDiv);
  const statusLabel = status || "unspecified";
  clinicalUnmapped.push({
    ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path,
    reason: `Non-generated narrative (status: ${statusLabel}) not carried by compact model`,
    ...(preview ? { summary: preview } : {}),
  });
}

/**
 * Checks `res.text` on a FHIR resource and routes `generated`/`extensions`/`empty` narratives to
 * `structuralIgnored[]` and `additional`/unspecified/unknown narratives to `clinicalUnmapped[]`.
 */
export function checkResourceNarrative(
  res: FhirResource,
  entryIndex: number | undefined,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): void {
  const resourceType = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  checkNarrativeObject(res.text, resourceType, entryIndex, "text", clinicalUnmapped, structuralIgnored);
}

/**
 * Records non-clinical FHIR `meta` server/profile fields (`versionId`, `lastUpdated`, `source`, `profile`)
 * and structural `narrativeLink` extensions in `structuralIgnored[]`.
 */
export function recordStructuralMeta(
  res: FhirResource,
  entryIndex: number | undefined,
  structuralIgnored: FromBundleIgnoredItem[],
): void {
  const resourceType = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  if (isRecord(res.meta)) {
    const presentFields: string[] = [];
    if (typeof res.meta.versionId === "string" && res.meta.versionId.trim()) presentFields.push("versionId");
    if (typeof res.meta.lastUpdated === "string" && res.meta.lastUpdated.trim()) presentFields.push("lastUpdated");
    if (typeof res.meta.source === "string" && res.meta.source.trim()) presentFields.push("source");
    if (Array.isArray(res.meta.profile) && res.meta.profile.length > 0) presentFields.push("profile");

    if (presentFields.length > 0) {
      structuralIgnored.push({
        ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
        resourceType,
        path: "meta",
        reason: `Resource metadata ignored (${presentFields.join(", ")})`,
      });
    }
  }

  if (Array.isArray(res.extension)) {
    const hasNarrativeLink = res.extension.some(
      (ext) => isRecord(ext) && ext.url === NARRATIVE_LINK_EXT_URL,
    );
    if (hasNarrativeLink) {
      structuralIgnored.push({
        ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
        resourceType,
        path: "extension",
        reason: "Structural narrativeLink extension ignored",
      });
    }
  }
}

/** Returns true if a resource carries `https://lab.smarthealth.cards/CodeSystem/codec-provenance#<code>`. */
export function hasCodecProvenanceTag(res: FhirResource, code = "codec-derived"): boolean {
  if (!isRecord(res.meta) || !Array.isArray(res.meta.tag)) return false;
  return res.meta.tag.some(
    (t) => isRecord(t) && t.system === CODEC_PROVENANCE_SYSTEM && t.code === code,
  );
}

/** Extracts a single clean `CompactCoding` or returns `undefined` if empty. */
export function extractCoding(
  raw: unknown,
  opts?: { maxSystem?: number; maxCode?: number; maxDisplay?: number; stripControlChars?: boolean },
): CompactCoding | undefined {
  if (!isRecord(raw)) return undefined;
  const strip = opts?.stripControlChars ?? false;
  const system = sanitizeText(raw.system, { maxBytes: opts?.maxSystem ?? 512, stripControlChars: strip });
  const code = sanitizeText(raw.code, { maxBytes: opts?.maxCode ?? 512, stripControlChars: strip });
  const display = sanitizeText(raw.display, { maxBytes: opts?.maxDisplay ?? 512, stripControlChars: strip });
  if (!system && !code && !display) return undefined;
  const out: CompactCoding = {};
  if (system) out.system = system;
  if (code) out.code = code;
  if (display) out.display = display;
  return out;
}

/** Extracts a clean `CompactCodeableConcept` or returns `undefined` if empty. */
export function extractCodeableConcept(
  raw: unknown,
  opts?: {
    maxCodings?: number;
    maxText?: number;
    maxSystem?: number;
    maxCode?: number;
    maxDisplay?: number;
    stripControlChars?: boolean;
  },
): CompactCodeableConcept | undefined {
  if (!isRecord(raw)) return undefined;
  const maxCodings = opts?.maxCodings ?? 8;
  const strip = opts?.stripControlChars ?? false;
  const codings: CompactCoding[] = [];

  if (Array.isArray(raw.coding)) {
    for (const item of raw.coding) {
      if (codings.length >= maxCodings) break;
      const c = extractCoding(item, {
        maxSystem: opts?.maxSystem ?? 512,
        maxCode: opts?.maxCode ?? 512,
        maxDisplay: opts?.maxDisplay ?? 512,
        stripControlChars: strip,
      });
      if (c) codings.push(c);
    }
  }

  const text = sanitizeText(raw.text, { maxBytes: opts?.maxText ?? 512, stripControlChars: strip });
  if (codings.length === 0 && !text) return undefined;

  const out: CompactCodeableConcept = {};
  if (codings.length > 0) out.coding = codings;
  if (text) out.text = text;
  return out;
}

/** Returns the first non-empty coding of a FHIR `CodeableConcept`. */
export function firstCoding(cc: unknown): CompactCoding | undefined {
  if (!isRecord(cc) || !Array.isArray(cc.coding)) return undefined;
  for (const raw of cc.coding) {
    const c = extractCoding(raw);
    if (c) return c;
  }
  return undefined;
}

/** Checks if a `CodeableConcept` contains any coding matching `codes` (and optional `system`). */
export function hasCoding(
  cc: unknown,
  codes: ReadonlySet<string> | readonly string[],
  system?: string,
): boolean {
  if (!isRecord(cc) || !Array.isArray(cc.coding)) return false;
  const set = codes instanceof Set ? codes : new Set(codes);
  for (const raw of cc.coding) {
    if (!isRecord(raw) || typeof raw.code !== "string") continue;
    if (!set.has(raw.code)) continue;
    if (system !== undefined && raw.system !== system) continue;
    return true;
  }
  return false;
}

/** Returns a concise human-readable label for a FHIR `CodeableConcept`. */
export function codeableConceptLabel(cc: unknown): string | undefined {
  if (!isRecord(cc)) return undefined;
  if (typeof cc.text === "string" && cc.text.trim()) return cc.text.trim();
  if (Array.isArray(cc.coding)) {
    for (const raw of cc.coding) {
      if (isRecord(raw) && typeof raw.display === "string" && raw.display.trim()) {
        return raw.display.trim();
      }
    }
    for (const raw of cc.coding) {
      if (isRecord(raw) && typeof raw.code === "string" && raw.code.trim()) {
        return raw.code.trim();
      }
    }
  }
  return undefined;
}

/**
 * Validates and normalizes a FHIR `date` or `dateTime` string for `ips-full` (`FhirDate`:
 * starts with 4 ASCII digits, `1..=64` UTF-8 bytes, no NUL/control characters).
 * Optionally collapses midnight UTC timestamps (`YYYY-MM-DDT00:00:00Z`) to `YYYY-MM-DD`.
 */
export function normalizeFhirDate(
  value: unknown,
  opts?: { stripMidnightUtc?: boolean },
): string | undefined {
  const s = sanitizeText(value, { maxBytes: 64, stripControlChars: true });
  if (!s) return undefined;
  if (!/^\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?)?)?$/.test(s)) {
    return undefined;
  }
  if (opts?.stripMidnightUtc) {
    const m = s.match(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|\+00:00|-00:00)$/);
    if (m) return m[1];
  }
  return s;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  const table = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return table[month - 1] ?? 0;
}

/** Extracts an exact ISO calendar date `YYYY-MM-DD` within `minYear..=maxYear` (default `1900..=2099`). */
export function extractIsoDate(
  value: unknown,
  minYear = 1900,
  maxYear = 2099,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < minYear || year > maxYear) return undefined;
  if (month < 1 || month > 12) return undefined;
  if (day < 1 || day > daysInMonth(year, month)) return undefined;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Formats an offset in minutes (`-720..=+840`) as `±HH:MM` (always `"+00:00"` for zero). */
export function formatUtcOffset(offsetMinutes: number): string {
  const clamped = Math.max(-720, Math.min(840, Math.trunc(offsetMinutes)));
  if (clamped === 0) return "+00:00";
  const sign = clamped < 0 ? "-" : "+";
  const abs = Math.abs(clamped);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return `${sign}${pad2(hh)}:${pad2(mm)}`;
}

/**
 * Parses a FHIR `dateTime` / `instant` string into UTC epoch seconds and normalized offset info.
 * Supports `YYYY-MM-DDTHH:MM`, `YYYY-MM-DDTHH:MM:SS`, fractional seconds, `Z`, and `±HH:MM`.
 */
export function parseFhirTimestamp(value: unknown): ParsedFhirTimestamp | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  const m = s.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):(\d{2}))?$/,
  );
  if (!m) return undefined;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const hasSeconds = m[6] !== undefined;
  const second = hasSeconds ? Number(m[6]) : 0;

  if (year < 1970 || year > 2099) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;

  let offsetMinutes = 0;
  let hasExplicitOffset = false;
  if (m[7]) {
    hasExplicitOffset = true;
    if (m[7] === "Z") {
      offsetMinutes = 0;
    } else {
      const sign = m[8] === "-" ? -1 : 1;
      const oh = Number(m[9]);
      const om = Number(m[10]);
      if (om > 59) return undefined;
      const total = sign * (oh * 60 + om);
      if (total < -720 || total > 840) return undefined;
      offsetMinutes = total;
    }
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
  const utcSeconds = Math.floor(utcMs / 1000);
  if (!Number.isFinite(utcSeconds)) return undefined;

  return {
    utcSeconds,
    offsetMinutes,
    offsetString: formatUtcOffset(offsetMinutes),
    hasExplicitOffset,
    hasSeconds,
    second,
    year,
  };
}

/**
 * Formats UTC epoch seconds into a local ISO 8601 timestamp at `offsetMinutes` with
 * `"minute"` (`YYYY-MM-DDTHH:MM±HH:MM`) or `"second"` (`YYYY-MM-DDTHH:MM:SS±HH:MM`) precision.
 * Returns `undefined` if the resulting local year falls outside `1970..=2099`.
 */
export function formatLocalTimestamp(
  utcSeconds: number,
  offsetMinutes: number,
  precision: "minute" | "second",
): string | undefined {
  const localMs = (utcSeconds + offsetMinutes * 60) * 1000;
  const d = new Date(localMs);
  const year = d.getUTCFullYear();
  if (year < 1970 || year > 2099) return undefined;
  const datePart = `${year}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const timePart =
    precision === "second"
      ? `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
      : `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  return `${datePart}T${timePart}${formatUtcOffset(offsetMinutes)}`;
}

/** Analysis of explicit vs naive (no-offset) UTC offsets across a set of parsed FHIR timestamps. */
export interface TimestampOffsetSummary {
  dominantOffsetMinutes: number;
  explicitCount: number;
  naiveCount: number;
  distinctExplicitOffsets: number[];
  hasMixedNaiveAndExplicit: boolean;
}

/**
 * Analyzes explicit vs naive (no-offset) timestamps and selects the dominant explicit UTC offset
 * (defaulting to `0` / `+00:00` when no explicit offsets are present).
 */
export function analyzeTimestampOffsets(timestamps: readonly ParsedFhirTimestamp[]): TimestampOffsetSummary {
  const counts = new Map<number, number>();
  let explicitCount = 0;
  let naiveCount = 0;
  for (const ts of timestamps) {
    if (!ts.hasExplicitOffset) {
      naiveCount++;
      continue;
    }
    explicitCount++;
    counts.set(ts.offsetMinutes, (counts.get(ts.offsetMinutes) ?? 0) + 1);
  }
  let dominantOffsetMinutes = 0;
  let bestCount = -1;
  for (const [offset, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      dominantOffsetMinutes = offset;
    }
  }
  return {
    dominantOffsetMinutes,
    explicitCount,
    naiveCount,
    distinctExplicitOffsets: [...counts.keys()],
    hasMixedNaiveAndExplicit: naiveCount > 0 && explicitCount > 0,
  };
}

/** Picks the most common explicit UTC offset (in minutes) across parsed timestamps, defaulting to `0` (`+00:00`). */
export function chooseDominantOffsetMinutes(timestamps: readonly ParsedFhirTimestamp[]): number {
  return analyzeTimestampOffsets(timestamps).dominantOffsetMinutes;
}

/** Extracts and parses an Observation's point-in-time timestamp from `effectiveDateTime` or `effectiveInstant`. */
export function extractObservationTimestamp(res: FhirResource): {
  parsed?: ParsedFhirTimestamp;
  path: "effectiveDateTime" | "effectiveInstant";
} {
  if (res.effectiveDateTime !== undefined) {
    return { parsed: parseFhirTimestamp(res.effectiveDateTime), path: "effectiveDateTime" };
  }
  if (res.effectiveInstant !== undefined) {
    return { parsed: parseFhirTimestamp(res.effectiveInstant), path: "effectiveInstant" };
  }
  return { parsed: undefined, path: "effectiveDateTime" };
}

/** Validated FHIR `Quantity` with finite numeric value and verified unit/comparator. */
export interface ValidatedQuantityOk {
  ok: true;
  value: number;
  unit: string;
  normalizedUnit: string;
  comparator?: string;
}

/** Rejection reason from `validateQuantity`. */
export interface ValidatedQuantityErr {
  ok: false;
  kind: "missing" | "non-numeric" | "comparator" | "missing-unit" | "unsupported-unit";
  reason: string;
  comparator?: string;
  unit?: string;
}

/** Result of validating a FHIR `Quantity` against unit and comparator constraints. */
export type ValidatedQuantityResult = ValidatedQuantityOk | ValidatedQuantityErr;

/**
 * Validates a FHIR `Quantity` object for compact domain codecs:
 * - requires finite numeric `value`
 * - rejects any `comparator` (`<`, `<=`, `>`, `>=`) unless explicitly listed in `allowedComparators`
 * - requires an explicit `code` or `unit` in `allowedUnits` (case-insensitive, whitespace-stripped)
 * - optionally checks `unitFamilies` to reject contradictory `code` vs `unit` pairs
 */
export function validateQuantity(
  raw: unknown,
  opts: {
    label: string;
    allowedUnits: ReadonlySet<string>;
    allowedComparators?: ReadonlySet<string>;
    unitFamilies?: Readonly<Record<string, string>>;
  },
): ValidatedQuantityResult {
  if (!isRecord(raw)) {
    return { ok: false, kind: "missing", reason: `${opts.label} missing valueQuantity` };
  }
  const rawVal = raw.value;
  if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
    return { ok: false, kind: "non-numeric", reason: `${opts.label} valueQuantity.value is not a finite number` };
  }

  const rawComp = typeof raw.comparator === "string" ? raw.comparator.trim() : "";
  if (rawComp) {
    if (!opts.allowedComparators || !opts.allowedComparators.has(rawComp)) {
      return {
        ok: false,
        kind: "comparator",
        comparator: rawComp,
        reason: `${opts.label} carries comparator "${rawComp}" which cannot be represented faithfully without altering clinical meaning`,
      };
    }
  }

  const codeRaw = typeof raw.code === "string" ? raw.code.trim() : "";
  const unitRaw = typeof raw.unit === "string" ? raw.unit.trim() : "";
  const normCode = codeRaw.toLowerCase().replace(/\s+/g, "");
  const normUnit = unitRaw.toLowerCase().replace(/\s+/g, "");

  if (!codeRaw && !unitRaw) {
    return {
      ok: false,
      kind: "missing-unit",
      reason: `${opts.label} missing explicit unit (cannot safely assume a default unit)`,
    };
  }

  if (codeRaw && !opts.allowedUnits.has(normCode)) {
    return {
      ok: false,
      kind: "unsupported-unit",
      unit: codeRaw,
      reason: `${opts.label} has unsupported unit code "${codeRaw}"`,
    };
  }

  if (codeRaw && unitRaw && opts.unitFamilies) {
    const codeFam = opts.unitFamilies[normCode];
    const unitFam = opts.unitFamilies[normUnit];
    if (codeFam && unitFam && codeFam !== unitFam) {
      return {
        ok: false,
        kind: "unsupported-unit",
        unit: `${codeRaw} / ${unitRaw}`,
        reason: `${opts.label} has contradictory code "${codeRaw}" and unit "${unitRaw}"`,
      };
    }
  }

  const chosenRaw = codeRaw || unitRaw;
  const chosenNorm = codeRaw ? normCode : normUnit;
  if (!opts.allowedUnits.has(chosenNorm)) {
    return {
      ok: false,
      kind: "unsupported-unit",
      unit: chosenRaw,
      reason: `${opts.label} has unsupported unit "${chosenRaw}"`,
    };
  }

  return {
    ok: true,
    value: rawVal,
    unit: chosenRaw,
    normalizedUnit: chosenNorm,
    ...(rawComp ? { comparator: rawComp } : {}),
  };
}

/**
 * Logs clinically significant Patient lifecycle/mortality flags (`deceasedBoolean`, `deceasedDateTime`,
 * `active: false`) that compact domain models cannot carry.
 */
export function checkPatientSafetyFields(
  pRes: FhirResource,
  entryIndex: number | undefined,
  codecName: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (pRes.deceasedBoolean === true) {
    clinicalUnmapped.push({
      ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
      resourceType: "Patient",
      path: "deceasedBoolean",
      reason: `Patient.deceasedBoolean is true (not carried by ${codecName} compact model)`,
    });
  } else if (typeof pRes.deceasedDateTime === "string" && pRes.deceasedDateTime.trim()) {
    clinicalUnmapped.push({
      ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
      resourceType: "Patient",
      path: "deceasedDateTime",
      reason: `Patient.deceasedDateTime not carried by ${codecName} compact model`,
      summary: pRes.deceasedDateTime.trim(),
    });
  }
  if (pRes.active === false) {
    clinicalUnmapped.push({
      ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
      resourceType: "Patient",
      path: "active",
      reason: `Patient.active is false (not carried by ${codecName} compact model)`,
    });
  }
}

/** Produces a concise human-readable summary string for an unmapped FHIR resource. */
export function summarizeResource(res: FhirResource): string {
  const rt = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  const parts: string[] = [rt];
  const label =
    codeableConceptLabel(res.code) ??
    codeableConceptLabel(res.type) ??
    (typeof res.description === "string" ? res.description.trim() : undefined) ??
    (typeof res.title === "string" ? res.title.trim() : undefined);
  if (label) {
    parts.push(truncateUtf8(label, 80));
  } else if (typeof res.id === "string" && res.id.trim()) {
    parts.push(`#${res.id.trim()}`);
  }
  if (typeof res.status === "string" && res.status.trim()) {
    parts.push(`(${res.status.trim()})`);
  }
  return parts.join(": ").replace(/: \(([^)]+)\)$/, " ($1)");
}

/** Extracts preferred HumanName (`family` and `given[]`) from a FHIR `name[]` array without mutating input. */
export function extractHumanName(
  names: unknown,
  opts?: { maxNameBytes?: number; maxGiven?: number; stripControlChars?: boolean },
): { family?: string; given?: string[] } {
  if (!Array.isArray(names) || names.length === 0) return {};
  const maxBytes = opts?.maxNameBytes ?? 512;
  const maxGiven = opts?.maxGiven ?? 8;
  const strip = opts?.stripControlChars ?? false;

  const parseOne = (raw: unknown): { family?: string; given?: string[]; use?: string } | undefined => {
    if (!isRecord(raw)) return undefined;
    let family = sanitizeText(raw.family, { maxBytes, stripControlChars: strip });
    const given: string[] = [];
    if (Array.isArray(raw.given)) {
      for (const g of raw.given) {
        if (given.length >= maxGiven) break;
        const clean = sanitizeText(g, { maxBytes, stripControlChars: strip });
        if (clean) given.push(clean);
      }
    }
    if (!family && given.length === 0) {
      const text = sanitizeText(raw.text, { maxBytes, stripControlChars: strip });
      if (text) {
        const tokens = text.split(/\s+/).filter(Boolean);
        if (tokens.length === 1) {
          family = tokens[0];
        } else if (tokens.length >= 2) {
          family = tokens[tokens.length - 1];
          for (const tok of tokens.slice(0, Math.min(tokens.length - 1, maxGiven))) {
            given.push(tok);
          }
        }
      }
    }
    if (!family && given.length === 0) return undefined;
    return {
      family,
      ...(given.length > 0 ? { given } : {}),
      use: typeof raw.use === "string" ? raw.use : undefined,
    };
  };

  const parsed = names.map(parseOne).filter((x): x is NonNullable<typeof x> => x !== undefined);
  if (parsed.length === 0) return {};

  const score = (n: { family?: string; given?: string[]; use?: string }): number => {
    let s = 0;
    if (n.family && n.given?.length) s += 10;
    else if (n.family || n.given?.length) s += 4;
    if (n.use === "official") s += 5;
    else if (n.use === "usual") s += 4;
    else if (n.use === "nickname" || n.use === "old") s -= 3;
    return s;
  };

  parsed.sort((a, b) => score(b) - score(a));
  const best = parsed[0]!;
  // Fill missing family or given from secondary name entry if needed
  let family = best.family;
  let given = best.given;
  if (!family) {
    family = parsed.find((p) => p.family)?.family;
  }
  if (!given || given.length === 0) {
    given = parsed.find((p) => p.given && p.given.length > 0)?.given;
  }
  return {
    ...(family ? { family } : {}),
    ...(given && given.length > 0 ? { given } : {}),
  };
}

/** Returns the standard FHIR R4 patient-reference property name (`"patient"` or `"subject"`) for a resource type. */
function getSubjectFieldName(resourceType: string): "patient" | "subject" {
  if (
    resourceType === "AllergyIntolerance" ||
    resourceType === "Immunization" ||
    resourceType === "Consent" ||
    resourceType === "Device"
  ) {
    return "patient";
  }
  return "subject";
}

/** Reads the subject/patient reference property from a FHIR resource without mutating it. */
function getSubjectRef(res: FhirResource): { field: "patient" | "subject"; ref: unknown } {
  const rt = typeof res.resourceType === "string" ? res.resourceType : "";
  const primaryField = getSubjectFieldName(rt);
  if (res[primaryField] !== undefined) {
    return { field: primaryField, ref: res[primaryField] };
  }
  if (rt !== "Device") {
    const altField = primaryField === "patient" ? "subject" : "patient";
    if (res[altField] !== undefined) {
      return { field: altField, ref: res[altField] };
    }
  }
  return { field: primaryField, ref: undefined };
}

/** Extracts an explicit FHIR resource type from a reference string (e.g. `"Group/1"` or `"https://…/Location/2"`). */
function extractExplicitRefType(refStr: string): string | undefined {
  const stripped = refStr.trim().replace(/\/_history\/[^/?#]+$/, "");
  const m = stripped.match(/(?:^|\/)([A-Z][A-Za-z0-9]+)\/[^/?#]+(?:[?#].*)?$/);
  return m ? m[1] : undefined;
}

/** Normalizes an external reference string for equality comparisons without collapsing distinct server URLs. */
function normalizeExternalRef(refStr: string): string {
  return refStr.trim().replace(/\/_history\/[^/?#]+$/, "");
}

/** Extracts a declared FHIR `Reference.type` resource type name (if present). */
function extractDeclaredRefType(ref: Record<string, unknown>): string | undefined {
  if (typeof ref.type !== "string") return undefined;
  const trimmed = ref.type.trim();
  if (!trimmed) return undefined;
  const slashIdx = trimmed.lastIndexOf("/");
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

/** Returns true if a `Reference.identifier` matches any identifier on the bundled `Patient` resource. */
function matchesPatientIdentifier(patientRes: FhirResource, refId: Record<string, unknown>): boolean {
  const val = typeof refId.value === "string" ? refId.value.trim() : "";
  if (!val) return false;
  const sys = typeof refId.system === "string" ? refId.system.trim() : "";
  if (!Array.isArray(patientRes.identifier)) return false;
  return patientRes.identifier.some((pi) => {
    if (!isRecord(pi)) return false;
    const pVal = typeof pi.value === "string" ? pi.value.trim() : "";
    if (pVal !== val) return false;
    if (sys) {
      const pSys = typeof pi.system === "string" ? pi.system.trim() : "";
      return pSys === sys;
    }
    return true;
  });
}

/** Builds a canonical comparison key for a `Reference.identifier` (or `undefined` when `value` is empty). */
function formatIdentifierKey(refId: Record<string, unknown>): string | undefined {
  const val = typeof refId.value === "string" ? refId.value.trim() : "";
  if (!val) return undefined;
  const sys = typeof refId.system === "string" ? refId.system.trim() : "";
  return `id:${sys}|${val}`;
}

/**
 * Validates that a FHIR Bundle is strictly scoped to at most a single `Patient`.
 *
 * Refuses Bundles that:
 * - contain more than one `Patient` resource in `Bundle.entry[]`
 * - reference a non-`Patient` subject (e.g. `Group`, `Location`, `RelatedPerson`)
 * - contain clinical resources referencing an unbundled/different `Patient` than the bundled `Patient`
 * - contain clinical resources referencing multiple distinct external patient references or identifiers
 *
 * Never mutates the input Bundle.
 */
export function validateSinglePatientScope(
  refMap: BundleRefMap,
  primaryPatient?: IndexedBundleEntry,
): SinglePatientScopeResult {
  const patientEntries = refMap.entries.filter((e) => e.resourceType === "Patient");
  if (patientEntries.length > 1) {
    return {
      ok: false,
      reason: `Multi-patient Bundle (found ${patientEntries.length} Patient resources); compact domain codecs only support single-patient records`,
    };
  }

  let effectivePrimaryPatient: IndexedBundleEntry | undefined;
  if (primaryPatient) {
    if (primaryPatient.resourceType !== "Patient") {
      return {
        ok: false,
        reason: `Primary subject references non-Patient resource (${primaryPatient.resourceType}); compact domain codecs only support Patient subjects`,
      };
    }
    if (patientEntries.length === 1 && primaryPatient.entryIndex !== patientEntries[0]!.entryIndex) {
      return {
        ok: false,
        reason:
          "Multi-patient Bundle: primary subject Patient differs from bundled Patient resource; compact domain codecs only support single-patient records",
      };
    }
    effectivePrimaryPatient = primaryPatient;
  } else if (patientEntries.length === 1) {
    effectivePrimaryPatient = patientEntries[0];
  }

  const observedKeys = new Set<string>();

  const inspectClinicalResource = (
    res: FhirResource,
    label: string,
    containerEntryIndex: number,
    containerResource?: FhirResource,
  ): string | undefined => {
    const { field, ref } = getSubjectRef(res);
    if (ref === undefined || !isRecord(ref)) return undefined;

    const declaredType = extractDeclaredRefType(ref);
    if (declaredType && declaredType !== "Patient") {
      return `${label}.${field} references non-Patient resource type "${declaredType}"; compact domain codecs only support Patient subjects`;
    }

    const resolved = refMap.resolve(ref, containerResource ?? res);
    if (resolved) {
      if (resolved.resourceType !== "Patient") {
        return `${label}.${field} references non-Patient resource ${resolved.resourceType}; compact domain codecs only support Patient subjects`;
      }
      if (
        effectivePrimaryPatient &&
        (resolved.entryIndex !== effectivePrimaryPatient.entryIndex ||
          resolved.resource !== effectivePrimaryPatient.resource)
      ) {
        return `Multi-patient Bundle: ${label}.${field} references a different Patient than primary Patient`;
      }
      observedKeys.add(
        resolved.entryIndex >= 0
          ? `entry:${resolved.entryIndex}`
          : `contained:${containerEntryIndex}:${resolved.id ?? ""}`,
      );
      return undefined;
    }

    if (typeof ref.reference === "string" && ref.reference.trim().length > 0) {
      const refStr = ref.reference.trim();
      const explicitType = extractExplicitRefType(refStr);
      if (explicitType && explicitType !== "Patient") {
        return `${label}.${field} references non-Patient resource "${refStr}"; compact domain codecs only support Patient subjects`;
      }
      if (effectivePrimaryPatient) {
        return `Multi-patient or mismatched subject reference: ${label}.${field} references "${refStr}", which does not match the bundled Patient`;
      }
      observedKeys.add(`ref:${normalizeExternalRef(refStr)}`);
      return undefined;
    }

    if (isRecord(ref.identifier)) {
      const idKey = formatIdentifierKey(ref.identifier);
      if (idKey) {
        if (effectivePrimaryPatient) {
          if (matchesPatientIdentifier(effectivePrimaryPatient.resource, ref.identifier)) {
            observedKeys.add(`entry:${effectivePrimaryPatient.entryIndex}`);
            return undefined;
          }
          return `Multi-patient or mismatched subject identifier: ${label}.${field} identifier does not match the bundled Patient`;
        }
        observedKeys.add(idKey);
      }
    }

    return undefined;
  };

  for (const e of refMap.entries) {
    if (CLINICAL_SUBJECT_RESOURCE_TYPES.has(e.resourceType) || (e.resourceType === "Device" && e.resource.patient !== undefined)) {
      const err = inspectClinicalResource(e.resource, `${e.resourceType}[${e.entryIndex}]`, e.entryIndex);
      if (err) return { ok: false, reason: err };
    }
    if (Array.isArray(e.resource.contained)) {
      for (let cIdx = 0; cIdx < e.resource.contained.length; cIdx++) {
        const contained = e.resource.contained[cIdx];
        if (!isRecord(contained) || typeof contained.resourceType !== "string") continue;
        if (
          CLINICAL_SUBJECT_RESOURCE_TYPES.has(contained.resourceType) ||
          (contained.resourceType === "Device" && contained.patient !== undefined)
        ) {
          const err = inspectClinicalResource(
            contained,
            `${e.resourceType}[${e.entryIndex}].contained[${cIdx}](${contained.resourceType})`,
            e.entryIndex,
            e.resource,
          );
          if (err) return { ok: false, reason: err };
        }
      }
    }
  }

  if (observedKeys.size > 1) {
    const labels = [...observedKeys].map((k) => k.replace(/^(?:ref|id|entry|contained):/, ""));
    return {
      ok: false,
      reason: `Multi-patient Bundle: clinical resources reference multiple distinct subjects (${labels.join(", ")}); compact domain codecs only support single-patient records`,
    };
  }

  const subjectKey = effectivePrimaryPatient
    ? effectivePrimaryPatient.entryIndex >= 0
      ? `entry:${effectivePrimaryPatient.entryIndex}`
      : observedKeys.size === 1
        ? [...observedKeys][0]
        : `contained:${effectivePrimaryPatient.id ?? ""}`
    : observedKeys.size === 1
      ? [...observedKeys][0]
      : undefined;

  return {
    ok: true,
    ...(effectivePrimaryPatient ? { primaryPatient: effectivePrimaryPatient } : {}),
    ...(subjectKey ? { subjectKey } : {}),
  };
}

/** Pure evaluator backing `checkResourceSubject` and `isResourceSubjectValid`. */
function evaluateResourceSubject(
  res: FhirResource,
  refMap: BundleRefMap,
  scope: SinglePatientScopeOk,
  containerResource?: FhirResource,
): { ok: true; field: "patient" | "subject" } | { ok: false; field: "patient" | "subject"; reason: string } {
  const { field, ref } = getSubjectRef(res);

  if (ref === undefined) {
    if (!scope.primaryPatient && !scope.subjectKey) {
      return { ok: true, field };
    }
    return {
      ok: false,
      field,
      reason: `Missing or unverifiable ${field} reference in a single-patient Bundle; excluded rather than attributing to Patient`,
    };
  }

  if (!isRecord(ref)) {
    return {
      ok: false,
      field,
      reason: `Unverifiable ${field} reference in a single-patient Bundle; excluded rather than attributing to Patient`,
    };
  }

  const declaredType = extractDeclaredRefType(ref);
  if (declaredType && declaredType !== "Patient") {
    return {
      ok: false,
      field,
      reason: `Non-Patient ${field} type "${declaredType}"; excluded`,
    };
  }

  const resolved = refMap.resolve(ref, containerResource ?? res);
  if (resolved) {
    if (resolved.resourceType !== "Patient") {
      return {
        ok: false,
        field,
        reason: `${field} resolves to non-Patient resource ${resolved.resourceType}; excluded`,
      };
    }
    if (
      scope.primaryPatient &&
      (resolved.entryIndex !== scope.primaryPatient.entryIndex ||
        resolved.resource !== scope.primaryPatient.resource)
    ) {
      return {
        ok: false,
        field,
        reason: `${field} resolves to a different Patient than primary Patient; excluded`,
      };
    }
    return { ok: true, field };
  }

  if (typeof ref.reference === "string" && ref.reference.trim().length > 0) {
    const refStr = ref.reference.trim();
    const explicitType = extractExplicitRefType(refStr);
    if (explicitType && explicitType !== "Patient") {
      return {
        ok: false,
        field,
        reason: `${field} references non-Patient resource "${refStr}"; excluded`,
      };
    }
    if (scope.primaryPatient) {
      return {
        ok: false,
        field,
        reason: `${field} reference "${refStr}" does not match bundled Patient; excluded`,
      };
    }
    if (scope.subjectKey === `ref:${normalizeExternalRef(refStr)}`) {
      return { ok: true, field };
    }
    return {
      ok: false,
      field,
      reason: `${field} reference "${refStr}" does not match Bundle subject; excluded`,
    };
  }

  if (isRecord(ref.identifier)) {
    const idKey = formatIdentifierKey(ref.identifier);
    if (idKey) {
      if (scope.primaryPatient) {
        if (matchesPatientIdentifier(scope.primaryPatient.resource, ref.identifier)) {
          return { ok: true, field };
        }
        return {
          ok: false,
          field,
          reason: `${field} identifier does not match bundled Patient; excluded`,
        };
      }
      if (scope.subjectKey === idKey) {
        return { ok: true, field };
      }
      return {
        ok: false,
        field,
        reason: `${field} identifier does not match Bundle subject; excluded`,
      };
    }
  }

  return {
    ok: false,
    field,
    reason: `Missing or unverifiable ${field} reference in a single-patient Bundle; excluded rather than attributing to Patient`,
  };
}

/** Pure boolean check matching `checkResourceSubject` without mutating any unmapped list (for `canProject`). */
export function isResourceSubjectValid(
  res: FhirResource,
  refMap: BundleRefMap,
  scope: SinglePatientScopeOk,
  containerResource?: FhirResource,
): boolean {
  return evaluateResourceSubject(res, refMap, scope, containerResource).ok;
}

/**
 * Verifies an individual clinical resource's `subject`/`patient` reference against the validated
 * single-patient scope. Excludes and logs any resource whose subject is missing or display-only
 * when a `Patient` or external subject key is present in the Bundle.
 */
export function checkResourceSubject(
  res: FhirResource,
  entryIndex: number | undefined,
  refMap: BundleRefMap,
  scope: SinglePatientScopeOk,
  clinicalUnmapped: FromBundleUnmappedItem[],
  containerResource?: FhirResource,
): boolean {
  const ev = evaluateResourceSubject(res, refMap, scope, containerResource);
  if (ev.ok) return true;
  const resourceType = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  clinicalUnmapped.push({
    ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path: ev.field,
    reason: ev.reason,
    summary: summarizeResource(res),
  });
  return false;
}

/**
 * Verifies that `res[field]` exactly equals `requiredValue` for codecs that hardcode that field
 * on round-trip decode (e.g. `Observation.status === "final"`, `Goal.lifecycleStatus === "active"`).
 * If not an exact match, logs an explicit `clinicalUnmapped` item and returns `false`.
 */
export function checkExactStatus(
  res: FhirResource,
  entryIndex: number | undefined,
  field: string,
  requiredValue: string,
  codecName: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): boolean {
  const raw = res[field];
  if (typeof raw === "string" && raw === requiredValue) {
    return true;
  }
  const resourceType = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  const actual = typeof raw === "string" && raw.trim() ? `"${raw.trim()}"` : "missing";
  clinicalUnmapped.push({
    ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path: field,
    reason: `${resourceType}.${field} is ${actual} (${codecName} hardcodes ${field}: '${requiredValue}' and cannot represent other statuses without altering clinical meaning); excluded`,
    summary: summarizeResource(res),
  });
  return false;
}

/** Single unrepresented `modifierExtension` or safety-critical extension finding. */
export interface SafetyExtensionFinding {
  kind: "modifierExtension" | "safety-extension";
  resourceType: string;
  entryIndex?: number;
  path: string;
  url?: string;
  reason: string;
}

/** Structured result returned by `checkSafetyExtensions`. */
export interface SafetyExtensionCheckResult {
  safe: boolean;
  safetyBlocked: boolean;
  findings: SafetyExtensionFinding[];
}

/**
 * Fail-closed safety error thrown by `checkSafetyExtensions` when an unrepresented
 * FHIR `modifierExtension` or safety-critical extension (e.g. revocation, precondition,
 * negation, or allergy certainty) would otherwise be silently dropped during projection.
 */
export class FromBundleSafetyError extends Error {
  readonly codecName?: string;
  readonly findings: readonly SafetyExtensionFinding[];

  constructor(
    message: string,
    findings: readonly SafetyExtensionFinding[],
    codecName?: string,
  ) {
    super(message);
    this.name = "FromBundleSafetyError";
    this.findings = findings;
    this.codecName = codecName;
  }
}

/** Options controlling `checkSafetyExtensions`. */
export interface CheckSafetyExtensionsOptions {
  /** Optional codec name included in error messages and `FromBundleSafetyError.codecName`. */
  codecName?: string;
  /** Optional zero-based Bundle entry index for findings on a single resource. */
  entryIndex?: number;
  /**
   * Extension URLs explicitly handled and faithfully represented by the calling codec.
   * Matching `modifierExtension` or safety-critical `extension` URLs are allowed through.
   */
  supportedExtensionUrls?: ReadonlySet<string> | readonly string[];
  /**
   * Override the set of safety-critical `extension` URLs that fail closed when unrepresented.
   * Defaults to `DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS`.
   */
  safetyCriticalExtensionUrls?: ReadonlySet<string> | readonly string[];
  /**
   * Additional safety-critical `extension` URLs merged on top of `safetyCriticalExtensionUrls`.
   */
  additionalSafetyExtensionUrls?: ReadonlySet<string> | readonly string[];
  /**
   * When `true` (default), throws `FromBundleSafetyError` on any safety finding.
   * When `false`, returns `{ safe: false, safetyBlocked: true, findings }` without throwing.
   */
  throwOnBlock?: boolean;
  /**
   * Optional `clinicalUnmapped[]` sink to also record each safety finding (useful with `throwOnBlock: false`).
   */
  clinicalUnmapped?: FromBundleUnmappedItem[];
}

function toUrlSet(urls?: ReadonlySet<string> | readonly string[]): Set<string> {
  if (!urls) return new Set<string>();
  const out = new Set<string>();
  for (const u of urls) {
    const trimmed = u.trim();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

/**
 * Fail-closed safety gate inspecting a FHIR resource (or entire FHIR `Bundle`) for:
 * 1. Any `modifierExtension` anywhere in the resource tree (root, nested BackboneElements,
 *    contained resources, primitive extensions, or nested sub-extensions) whose `url` is not
 *    explicitly listed in `opts.supportedExtensionUrls`.
 * 2. Any `extension` anywhere in the resource tree whose `url` is in the safety-critical set
 *    (defaulting to `DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS` plus `additionalSafetyExtensionUrls`)
 *    and not listed in `opts.supportedExtensionUrls`.
 *
 * Throws `FromBundleSafetyError` by default (`throwOnBlock !== false`), or returns structured
 * findings `{ safe, safetyBlocked, findings }` when `throwOnBlock: false`. Never mutates input.
 */
export function checkSafetyExtensions(
  resource: unknown,
  opts?: CheckSafetyExtensionsOptions,
): SafetyExtensionCheckResult {
  if (!isRecord(resource)) {
    return { safe: true, safetyBlocked: false, findings: [] };
  }

  const supportedUrls = toUrlSet(opts?.supportedExtensionUrls);
  const safetyUrls = opts?.safetyCriticalExtensionUrls
    ? toUrlSet(opts.safetyCriticalExtensionUrls)
    : new Set<string>(DEFAULT_SAFETY_CRITICAL_EXTENSION_URLS);
  if (opts?.additionalSafetyExtensionUrls) {
    for (const u of opts.additionalSafetyExtensionUrls) {
      const trimmed = u.trim();
      if (trimmed) safetyUrls.add(trimmed);
    }
  }

  const findings: SafetyExtensionFinding[] = [];
  const visited = new WeakSet<object>();

  const rootResourceType =
    typeof resource.resourceType === "string" && resource.resourceType.trim()
      ? resource.resourceType.trim()
      : "Resource";

  const walk = (
    node: unknown,
    path: string,
    currentResourceType: string,
    currentEntryIndex: number | undefined,
  ): void => {
    if (!node || typeof node !== "object") return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, currentResourceType, currentEntryIndex);
      }
      return;
    }

    const obj = node as Record<string, unknown>;

    // 1. Inspect `modifierExtension` (fail closed on any unrepresented or malformed entry).
    if ("modifierExtension" in obj && obj.modifierExtension !== undefined && obj.modifierExtension !== null) {
      const modPath = path ? `${path}.modifierExtension` : "modifierExtension";
      if (!Array.isArray(obj.modifierExtension)) {
        findings.push({
          kind: "modifierExtension",
          resourceType: currentResourceType,
          ...(currentEntryIndex !== undefined && currentEntryIndex >= 0 ? { entryIndex: currentEntryIndex } : {}),
          path: modPath,
          reason: `Malformed modifierExtension on ${currentResourceType} at ${modPath} cannot be safely ignored`,
        });
      } else {
        for (let i = 0; i < obj.modifierExtension.length; i++) {
          const item = obj.modifierExtension[i];
          const itemPath = `${modPath}[${i}]`;
          const url = isRecord(item) && typeof item.url === "string" ? item.url.trim() : "";
          if (!url || !supportedUrls.has(url)) {
            findings.push({
              kind: "modifierExtension",
              resourceType: currentResourceType,
              ...(currentEntryIndex !== undefined && currentEntryIndex >= 0 ? { entryIndex: currentEntryIndex } : {}),
              path: itemPath,
              ...(url ? { url } : {}),
              reason: url
                ? `Unrepresented FHIR modifierExtension "${url}" cannot be safely ignored`
                : `Unrepresented FHIR modifierExtension (missing url) at ${itemPath} cannot be safely ignored`,
            });
          }
          // Recurse into modifierExtension object to catch nested modifierExtension / safety sub-extensions.
          walk(item, itemPath, currentResourceType, currentEntryIndex);
        }
      }
    }

    // 2. Inspect `extension` against safety-critical URLs.
    if (Array.isArray(obj.extension)) {
      const extPath = path ? `${path}.extension` : "extension";
      for (let i = 0; i < obj.extension.length; i++) {
        const item = obj.extension[i];
        const itemPath = `${extPath}[${i}]`;
        const url = isRecord(item) && typeof item.url === "string" ? item.url.trim() : "";
        if (url && safetyUrls.has(url) && !supportedUrls.has(url)) {
          findings.push({
            kind: "safety-extension",
            resourceType: currentResourceType,
            ...(currentEntryIndex !== undefined && currentEntryIndex >= 0 ? { entryIndex: currentEntryIndex } : {}),
            path: itemPath,
            url,
            reason: `Unrepresented safety-critical extension "${url}" cannot be safely ignored`,
          });
        }
        walk(item, itemPath, currentResourceType, currentEntryIndex);
      }
    }

    // 3. Recurse into all other child fields (handling Bundle.entry[] and contained[] context cleanly).
    for (const key of Object.keys(obj)) {
      if (key === "modifierExtension" || key === "extension") continue;
      const val = obj[key];
      if (!val || typeof val !== "object") continue;

      if (key === "entry" && currentResourceType === "Bundle" && path === "" && Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
          const entryObj = val[i];
          if (!isRecord(entryObj) || visited.has(entryObj)) continue;
          visited.add(entryObj);
          // Check Bundle.entry[i] itself (e.g. entry.modifierExtension) and its nested resource.
          const entryRes = isRecord(entryObj.resource) ? entryObj.resource : undefined;
          const entryResType =
            entryRes && typeof entryRes.resourceType === "string" && entryRes.resourceType.trim()
              ? entryRes.resourceType.trim()
              : currentResourceType;
          for (const ek of Object.keys(entryObj)) {
            if (ek === "resource") {
              if (entryRes) {
                walk(entryRes, "", entryResType, i);
              }
            } else if (ek === "modifierExtension" || ek === "extension") {
              // Walk only that field on entryObj via a focused wrapper check below.
              walk({ [ek]: entryObj[ek] }, `entry[${i}]`, "Bundle", i);
            } else {
              walk(entryObj[ek], `entry[${i}].${ek}`, "Bundle", i);
            }
          }
        }
        continue;
      }

      if (key === "contained" && Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
          const containedRes = val[i];
          const containedType =
            isRecord(containedRes) && typeof containedRes.resourceType === "string" && containedRes.resourceType.trim()
              ? containedRes.resourceType.trim()
              : currentResourceType;
          const childPath = path ? `${path}.contained[${i}]` : `contained[${i}]`;
          walk(containedRes, childPath, containedType, currentEntryIndex);
        }
        continue;
      }

      const childPath = path ? `${path}.${key}` : key;
      walk(val, childPath, currentResourceType, currentEntryIndex);
    }
  };

  walk(resource, "", rootResourceType, opts?.entryIndex);

  if (findings.length > 0 && opts?.clinicalUnmapped) {
    for (const f of findings) {
      opts.clinicalUnmapped.push({
        ...(f.entryIndex !== undefined && f.entryIndex >= 0 ? { entryIndex: f.entryIndex } : {}),
        resourceType: f.resourceType,
        path: f.path,
        reason: f.reason,
        ...(f.url ? { summary: f.url } : {}),
      });
    }
  }

  if (findings.length > 0 && opts?.throwOnBlock !== false) {
    const prefix = opts?.codecName ? `[${opts.codecName}] ` : "";
    const preview = findings
      .slice(0, 3)
      .map((f) => `${f.resourceType}${f.entryIndex !== undefined ? `[${f.entryIndex}]` : ""}.${f.path}${f.url ? ` (${f.url})` : ""}`)
      .join("; ");
    const suffix = findings.length > 3 ? ` (+${findings.length - 3} more)` : "";
    throw new FromBundleSafetyError(
      `${prefix}Safety-blocked projection: ${findings.length} unrepresented modifier/safety-critical extension(s): ${preview}${suffix}`,
      findings,
      opts?.codecName,
    );
  }

  return {
    safe: findings.length === 0,
    safetyBlocked: findings.length > 0,
    findings,
  };
}

/** One detected discrepancy between an upstream derived summary metric and its re-synthesized value. */
export interface DerivedSummaryDiscrepancy {
  metric: string;
  sourceValue: number;
  computedValue?: number;
  delta?: number;
  tolerance: number;
  reason: string;
}

/** Structured result returned by `verifyDerivedSummary`. */
export interface DerivedSummaryVerificationResult {
  consistent: boolean;
  checkedMetrics: string[];
  discrepancies: DerivedSummaryDiscrepancy[];
}

/** Inputs to `verifyDerivedSummary`. */
export interface VerifyDerivedSummaryParams {
  /** Upstream summary metric values present in the source Bundle (undefined/null entries are skipped). */
  sourceMetrics: Readonly<Record<string, number | null | undefined>>;
  /** Re-synthesized summary metric values computed from the projected compact data. */
  computedMetrics: Readonly<Record<string, number | null | undefined>>;
  /**
   * Maximum permitted absolute difference `|source - computed|` per metric.
   * Accepts a single numeric tolerance for all metrics or a per-metric map (with optional `default`).
   * Defaults to `0` (exact match).
   */
  tolerance?: number | Readonly<Record<string, number>>;
  /** FHIR resourceType owning the upstream summary (e.g. `"Observation"`). */
  resourceType: string;
  /** Optional zero-based Bundle entry index for the upstream summary resource. */
  entryIndex?: number;
  /** Optional per-metric Bundle entry index overrides when metrics come from separate resources. */
  entryIndices?: Readonly<Record<string, number | undefined>>;
  /** Optional human-readable labels per metric key. */
  labels?: Readonly<Record<string, string>>;
  /** Optional unit suffixes per metric key (e.g. `"mg/dL"`, `"mmHg"`, `"%"`). */
  units?: Readonly<Record<string, string>>;
  /** Optional path prefix used in `clinicalUnmapped[].path` (default `"derivedSummary"`). */
  pathPrefix?: string;
  /** Destination array for recording any detected clinical discrepancies. */
  clinicalUnmapped: FromBundleUnmappedItem[];
}

function formatMetricNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : Number(value.toFixed(4)).toString();
}

function resolveMetricTolerance(
  metric: string,
  tolerance?: number | Readonly<Record<string, number>>,
): number {
  if (tolerance === undefined) return 0;
  const raw = typeof tolerance === "number" ? tolerance : (tolerance[metric] ?? tolerance.default ?? 0);
  if (!Number.isFinite(raw) || raw < 0) {
    throw new RangeError(`verifyDerivedSummary tolerance for "${metric}" must be a finite number >= 0 (got ${String(raw)})`);
  }
  return raw;
}

/**
 * Verifies upstream derived summary statistics (e.g. 31-day CGM Mean/GMI/CV, CardX AverageSMBP,
 * growth percentiles, or dental summary counts) against re-synthesized values computed from the
 * projected compact model. Any discrepancy exceeding `tolerance` (or any upstream metric that
 * could not be re-synthesized) is recorded explicitly in `clinicalUnmapped[]` rather than
 * silently overwritten.
 */
export function verifyDerivedSummary(
  params: VerifyDerivedSummaryParams,
): DerivedSummaryVerificationResult {
  const {
    sourceMetrics,
    computedMetrics,
    tolerance,
    resourceType,
    entryIndex,
    entryIndices,
    labels,
    units,
    pathPrefix = "derivedSummary",
    clinicalUnmapped,
  } = params;

  const checkedMetrics: string[] = [];
  const discrepancies: DerivedSummaryDiscrepancy[] = [];

  for (const metric of Object.keys(sourceMetrics)) {
    const sourceVal = sourceMetrics[metric];
    if (typeof sourceVal !== "number" || !Number.isFinite(sourceVal)) {
      continue;
    }

    checkedMetrics.push(metric);
    const tol = resolveMetricTolerance(metric, tolerance);
    const computedVal = computedMetrics[metric];
    const label = labels?.[metric] ?? metric;
    const unitSuffix = units?.[metric] ? ` ${units[metric]}` : "";
    const resolvedEntryIndex =
      entryIndices && Object.prototype.hasOwnProperty.call(entryIndices, metric)
        ? entryIndices[metric]
        : entryIndex;
    const path = pathPrefix ? `${pathPrefix}.${metric}` : metric;

    if (typeof computedVal !== "number" || !Number.isFinite(computedVal)) {
      const reason = `Upstream derived summary "${label}" (${formatMetricNumber(sourceVal)}${unitSuffix}) could not be re-synthesized from projected data`;
      discrepancies.push({
        metric,
        sourceValue: sourceVal,
        tolerance: tol,
        reason,
      });
      clinicalUnmapped.push({
        ...(resolvedEntryIndex !== undefined && resolvedEntryIndex >= 0 ? { entryIndex: resolvedEntryIndex } : {}),
        resourceType,
        path,
        reason,
        summary: `source=${formatMetricNumber(sourceVal)}${unitSuffix}, computed=unavailable`,
      });
      continue;
    }

    const delta = Math.abs(sourceVal - computedVal);
    // Tiny floating-point grace when tol > 0 prevents IEEE-754 artifacts like |6.9 - 6.7| = 0.20000000000000018 > 0.2.
    const eps = tol > 0 ? Math.max(1e-9, tol * 1e-9) : 0;
    if (delta > tol + eps) {
      const reason = `Upstream derived summary "${label}" (${formatMetricNumber(sourceVal)}${unitSuffix}) differs from re-synthesized value (${formatMetricNumber(computedVal)}${unitSuffix}) by ${formatMetricNumber(delta)}${unitSuffix} (tolerance ±${formatMetricNumber(tol)}${unitSuffix})`;
      discrepancies.push({
        metric,
        sourceValue: sourceVal,
        computedValue: computedVal,
        delta,
        tolerance: tol,
        reason,
      });
      clinicalUnmapped.push({
        ...(resolvedEntryIndex !== undefined && resolvedEntryIndex >= 0 ? { entryIndex: resolvedEntryIndex } : {}),
        resourceType,
        path,
        reason,
        summary: `source=${formatMetricNumber(sourceVal)}${unitSuffix}, computed=${formatMetricNumber(computedVal)}${unitSuffix}, delta=${formatMetricNumber(delta)}${unitSuffix}`,
      });
    }
  }

  return {
    consistent: discrepancies.length === 0,
    checkedMetrics,
    discrepancies,
  };
}

export interface ThinBundleForEncodeOptions {
  /** Optional issuer-side preparation policy (`verbatim` vs `compact` / custom fields). */
  policy?: PreparePolicy;
  /** Optional `shc2-merkle-encode.wasm` instance for WASM-backed `shc2_prepare`. */
  wasmEncoder?: MerklePrepareCapable;
  /** Optional domain projection metadata to surface transparently in `thinningReport`. */
  projection?: Pick<FromBundleResult<unknown>, "codecName" | "igLabel" | "clinicalUnmapped" | "structuralIgnored" | "sourceEntries" | "mappedEntries">;
}

/**
 * Runs optional issuer-side preparation & domain thinning metadata aggregation BEFORE `shc2-merkle`
 * encoding, returning `{ bundle, thinningReport }` with transparent counts/reasons of what was
 * thinned vs. preserved for Compose/Lab UI display.
 */
export function thinBundleForEncode<T = any>(
  bundle: T,
  opts?: ThinBundleForEncodeOptions,
): PrepareBundleResult<T> {
  const prepared = prepareBundle(bundle, opts?.policy, { wasmEncoder: opts?.wasmEncoder });
  const proj = opts?.projection;
  if (!proj) {
    return prepared;
  }

  const extraChanges: ThinningChangeItem[] = [];
  const extraReceipts: string[] = [];

  if (proj.structuralIgnored.length > 0) {
    extraChanges.push({
      category: "projection",
      action: `${proj.codecName}:structural-ignored`,
      count: proj.structuralIgnored.length,
      preservedCount: proj.mappedEntries,
      reason: `Omitted ${proj.structuralIgnored.length} non-clinical structural item(s) during ${proj.igLabel} projection`,
    });
    extraReceipts.push(
      `Omitted ${proj.structuralIgnored.length} structural item(s) in ${proj.igLabel} (${proj.mappedEntries}/${proj.sourceEntries} entries mapped)`,
    );
  }

  if (proj.clinicalUnmapped.length > 0) {
    extraChanges.push({
      category: "projection",
      action: `${proj.codecName}:clinical-unmapped`,
      count: proj.clinicalUnmapped.length,
      preservedCount: proj.mappedEntries,
      reason: `${proj.clinicalUnmapped.length} clinical item(s) outside ${proj.igLabel} compact projection (recommend SHLink or verbatim Merkle encode)`,
    });
    extraReceipts.push(
      `${proj.clinicalUnmapped.length} clinical item(s) unmapped in ${proj.igLabel}`,
    );
  }

  if (extraChanges.length === 0) {
    return prepared;
  }

  return {
    bundle: prepared.bundle,
    thinningReport: {
      ...prepared.thinningReport,
      mode: "thinned",
      changed: true,
      changes: [...prepared.thinningReport.changes, ...extraChanges],
      receipts: [...prepared.thinningReport.receipts, ...extraReceipts],
    },
  };
}
