// Shared sender-side FHIR Bundle -> compact codec model projection contract and pure helpers.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero side effects,
// and never mutates input Bundle objects.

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
 * Inspects a FHIR Narrative object (`{ status?, div? }`) and classifies it:
 * - `status: "generated"` or `"empty"` -> `structuralIgnored`
 * - `status: "additional"`, `"extensions"`, or missing/unknown status with non-empty text -> `clinicalUnmapped`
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
  if (status === "generated" || status === "empty") {
    structuralIgnored.push({
      ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
      resourceType,
      path,
      reason:
        status === "empty"
          ? "Empty narrative ignored (re-synthesized by viewer)"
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
 * Checks `res.text` on a FHIR resource and routes generated/empty narratives to
 * `structuralIgnored[]` and `additional`/`extensions`/unspecified narratives to `clinicalUnmapped[]`.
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

/** Picks the most common explicit UTC offset (in minutes) across parsed timestamps, defaulting to `0` (`+00:00`). */
export function chooseDominantOffsetMinutes(timestamps: readonly ParsedFhirTimestamp[]): number {
  const counts = new Map<number, number>();
  for (const ts of timestamps) {
    if (!ts.hasExplicitOffset) continue;
    counts.set(ts.offsetMinutes, (counts.get(ts.offsetMinutes) ?? 0) + 1);
  }
  if (counts.size === 0) return 0;
  let bestOffset = 0;
  let bestCount = -1;
  for (const [offset, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestOffset = offset;
    }
  }
  return bestOffset;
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
