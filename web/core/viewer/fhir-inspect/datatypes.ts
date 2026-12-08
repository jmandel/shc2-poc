/**
 * web/core/viewer/fhir-inspect/datatypes.ts — Lossless, shape-driven formatters for FHIR
 * datatypes (R4 + R5), producing FactValue view models.
 *
 * Every formatter is LOSSLESS: a recognised datatype keeps its raw parts (iso dates, codes,
 * systems, numbers) next to the friendly text, and any key it does not recognise makes it fall
 * back to a generic `struct` so nothing is ever dropped. Datatype detection uses FHIR's
 * spec-defined element names only (no sample-specific heuristics).
 *
 * ZERO React, ZERO DOM, ZERO HTML strings.
 */
import { fmtDate, fmtDateTime, fmtPeriod, intFmt } from "../fhir-helpers.ts";
import type { CodingVM, Fact, FactValue, StatusVM, Tone } from "./types.ts";

/* ------------------------------------------------------------------------------------------ */
/* Small utilities                                                                              */
/* ------------------------------------------------------------------------------------------ */

export function isObj(v: unknown): v is Record<string, any> {
  return v != null && typeof v === "object" && !Array.isArray(v);
}

export function isEmpty(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === "string") return v.length === 0;
  if (Array.isArray(v)) return v.every(isEmpty);
  if (isObj(v)) return Object.keys(v).every((k) => isEmpty(v[k]));
  return false;
}

const keysOf = (o: Record<string, any>) => Object.keys(o).filter((k) => !isEmpty(o[k]));
const onlyKeys = (o: Record<string, any>, allowed: ReadonlySet<string>) =>
  keysOf(o).every((k) => allowed.has(k));

/** "onsetDateTime" → "Onset date time"; "_birthDate" → "Birth date (extension)". */
export function humanizeKey(key: string): string {
  if (key.startsWith("_")) return `${humanizeKey(key.slice(1))} (extension)`;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Short label for an extension URL: last path segment, minus common prefixes. */
export function extensionLabel(url: string): string {
  if (!url) return "Extension";
  if (!/[/:]/.test(url)) return humanizeKey(url); // nested sub-extension ("gene", "status")
  const tail = url.split(/[/#]/).filter(Boolean).pop() ?? url;
  return tail;
}

/* ------------------------------------------------------------------------------------------ */
/* Code systems & status                                                                       */
/* ------------------------------------------------------------------------------------------ */

const SYSTEM_LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^http:\/\/loinc\.org/, "LOINC"],
  [/^http:\/\/snomed\.info\/sct/, "SNOMED CT"],
  [/^http:\/\/www\.nlm\.nih\.gov\/research\/umls\/rxnorm/, "RxNorm"],
  [/^http:\/\/hl7\.org\/fhir\/sid\/cvx/, "CVX"],
  [/^http:\/\/hl7\.org\/fhir\/sid\/icd-10-cm/, "ICD-10-CM"],
  [/^http:\/\/hl7\.org\/fhir\/sid\/icd-10/, "ICD-10"],
  [/^http:\/\/hl7\.org\/fhir\/sid\/ndc/, "NDC"],
  [/^http:\/\/unitsofmeasure\.org/, "UCUM"],
  [/^http:\/\/www\.ama-assn\.org\/go\/cpt/, "CPT"],
  [/^http:\/\/www\.genenames\.org/, "HGNC"],
  [/^http:\/\/varnomen\.hgvs\.org/, "HGVS"],
  [/^http:\/\/www\.ncbi\.nlm\.nih\.gov\/clinvar/, "ClinVar"],
  [/^http:\/\/hl7\.org\/fhir\/sid\/us-npi/, "NPI"],
  [/^http:\/\/nucc\.org\/provider-taxonomy/, "NUCC"],
  [/^urn:ietf:bcp:47/, "BCP-47"],
  [/^urn:iso:std:iso:3166/, "ISO 3166"],
  [/^http:\/\/standardterms\.edqm\.eu/, "EDQM"],
  [/^http:\/\/www\.whocc\.no\/atc/, "ATC"],
];

export function isWellKnownSystem(system: string): boolean {
  return SYSTEM_LABELS.some(([re]) => re.test(system));
}

export function systemLabel(system: string): string {
  if (!system) return "";
  for (const [re, label] of SYSTEM_LABELS) if (re.test(system)) return label;
  if (system.startsWith("urn:oid:")) return `OID ${system.slice(8)}`;
  const tail = system.split(/[/#]/).filter(Boolean).pop() ?? system;
  return tail;
}

const STATUS_TONES: ReadonlyArray<readonly [ReadonlySet<string>, Tone]> = [
  [
    new Set([
      "active", "completed", "final", "amended", "corrected", "accepted", "achieved",
      "in-progress", "confirmed", "current", "available", "valid", "issued",
    ]),
    "ok",
  ],
  [
    new Set([
      "preliminary", "draft", "on-hold", "proposed", "planned", "registered", "partial",
      "unconfirmed", "provisional", "differential", "requested", "suspended", "intended",
      "not-taken", "recurrence", "relapse",
    ]),
    "warn",
  ],
  [new Set(["entered-in-error", "refuted", "rejected", "revoked", "cancelled"]), "alert"],
  [
    new Set([
      "inactive", "resolved", "remission", "stopped", "ended", "superseded", "retired",
      "unknown", "not-done", "abandoned", "inactive", "unavailable",
    ]),
    "muted",
  ],
];

export function statusTone(code: string): Tone {
  const c = code.toLowerCase();
  for (const [set, tone] of STATUS_TONES) if (set.has(c)) return tone;
  return "neutral";
}

/** Status from a `code` string or a CodeableConcept (clinicalStatus etc.). */
export function statusVM(v: unknown): StatusVM | undefined {
  if (typeof v === "string" && v) return { text: v, tone: statusTone(v) };
  if (isObj(v)) {
    const codings = codingsVM(v);
    const code = codings.find((c) => c.code)?.code ?? "";
    // Status concepts read best as their display or bare code (never "system code").
    const text = (typeof v.text === "string" && v.text) || codings.find((c) => c.display)?.display || code;
    if (text || code) return { text: text || code, tone: statusTone(code || text) };
  }
  return undefined;
}

/* ------------------------------------------------------------------------------------------ */
/* Text helpers usable from summary passes                                                      */
/* ------------------------------------------------------------------------------------------ */

export function codingsVM(cc: any): CodingVM[] {
  const list: any[] = Array.isArray(cc?.coding) ? cc.coding : isObj(cc) && (cc.code || cc.system) ? [cc] : [];
  const out: CodingVM[] = [];
  for (const c of list) {
    if (!isObj(c)) continue;
    const vm: CodingVM = {
      system: typeof c.system === "string" ? c.system : "",
      systemLabel: systemLabel(typeof c.system === "string" ? c.system : ""),
      code: c.code != null ? String(c.code) : "",
      display: typeof c.display === "string" ? c.display : "",
    };
    if (typeof c.version === "string") vm.version = c.version;
    if (vm.system && isWellKnownSystem(vm.system)) vm.wellKnown = true;
    if (typeof c.userSelected === "boolean") vm.userSelected = c.userSelected;
    out.push(vm);
  }
  return out;
}

/** Best human label of a CodeableConcept / Coding / code / CodeableReference.concept. */
export function ccText(cc: any): string {
  if (cc == null) return "";
  if (typeof cc === "string") return cc;
  if (Array.isArray(cc)) return cc.map(ccText).filter(Boolean).join(", ");
  if (!isObj(cc)) return String(cc);
  if (isObj(cc.concept)) return ccText(cc.concept); // R5 CodeableReference
  if (typeof cc.text === "string" && cc.text) return cc.text;
  for (const c of codingsVM(cc)) if (c.display) return c.display;
  for (const c of codingsVM(cc)) if (c.code) return c.systemLabel ? `${c.systemLabel} ${c.code}` : c.code;
  return "";
}

/** "system|code" of the first coding, for grouping. */
export function ccKey(cc: any): string {
  const c = codingsVM(isObj(cc?.concept) ? cc.concept : cc)[0];
  if (c?.code) return `${c.system}|${c.code}`;
  return ccText(cc);
}

export function quantityText(q: any): string {
  if (!isObj(q)) return "";
  const comp = typeof q.comparator === "string" ? q.comparator : "";
  const val = typeof q.value === "number" ? intFmtMaybe(q.value) : q.value != null ? String(q.value) : "";
  const unit =
    typeof q.unit === "string" && q.unit
      ? q.unit
      : typeof q.currency === "string"
        ? q.currency
        : typeof q.code === "string"
          ? q.code
          : "";
  if (typeof q.currency === "string" && !q.unit) {
    return `${comp}${val} ${q.currency}`.trim();
  }
  return `${comp}${val}${val && unit ? " " : ""}${unit}`.trim();
}

function intFmtMaybe(n: number): string {
  return Number.isInteger(n) && Math.abs(n) >= 10_000 ? intFmt.format(n) : String(n);
}

export function rangeText(r: any): string {
  if (!isObj(r)) return "";
  const lo = quantityText(r.low);
  const hi = quantityText(r.high);
  if (lo && hi) return `${lo} – ${hi}`;
  if (lo) return `≥ ${lo}`;
  if (hi) return `≤ ${hi}`;
  return "";
}

export function dateText(iso: string): string {
  return /T\d{2}:\d{2}/.test(iso) ? fmtDateTime(iso) : fmtDate(iso);
}

/** {text, iso} for summaries; accepts dateTime strings or Periods. */
export function dateOf(v: unknown): { text: string; iso: string } | undefined {
  if (typeof v === "string" && v) return { text: dateText(v), iso: v };
  if (isObj(v) && (v.start || v.end)) {
    return { text: fmtPeriod(v as any), iso: String(v.start ?? v.end) };
  }
  return undefined;
}

export function humanNameText(n: any): string {
  if (typeof n === "string") return n;
  if (Array.isArray(n)) return humanNameText(n[0]);
  if (!isObj(n)) return "";
  if (typeof n.text === "string" && n.text.trim()) return n.text.trim();
  const parts = [
    ...(Array.isArray(n.prefix) ? n.prefix : []),
    ...(Array.isArray(n.given) ? n.given : []),
    typeof n.family === "string" ? n.family : "",
  ].filter((x) => typeof x === "string" && x);
  const suffix = Array.isArray(n.suffix) ? n.suffix.filter(Boolean).join(" ") : "";
  const full = parts.join(" ");
  return suffix ? `${full}, ${suffix}` : full;
}

export function addressText(a: any): string {
  if (!isObj(a)) return "";
  if (typeof a.text === "string" && a.text) return a.text;
  const line = Array.isArray(a.line) ? a.line.filter(Boolean).join(", ") : "";
  const cityLine = [a.city, [a.state, a.postalCode].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  return [line, a.district, cityLine, a.country].filter(Boolean).join(", ");
}

export function timingText(t: any): string {
  if (!isObj(t)) return "";
  const code = ccText(t.code);
  const r = isObj(t.repeat) ? t.repeat : null;
  const parts: string[] = [];
  if (code) parts.push(code);
  if (r) {
    if (r.frequency != null && r.period != null) {
      const per = r.period === 1 ? r.periodUnit : `${r.period} ${r.periodUnit}`;
      const freq = r.frequencyMax ? `${r.frequency}–${r.frequencyMax}` : String(r.frequency);
      parts.push(`${freq}× per ${UNIT_WORD[r.periodUnit] && r.period === 1 ? UNIT_WORD[r.periodUnit] : per}`);
    }
    if (Array.isArray(r.when) && r.when.length) parts.push(r.when.join(", "));
    if (Array.isArray(r.timeOfDay) && r.timeOfDay.length) parts.push(`at ${r.timeOfDay.join(", ")}`);
    if (Array.isArray(r.dayOfWeek) && r.dayOfWeek.length) parts.push(r.dayOfWeek.join(", "));
    if (r.boundsPeriod) parts.push(fmtPeriod(r.boundsPeriod));
    if (r.count != null) parts.push(`${r.count} times`);
  }
  if (Array.isArray(t.event) && t.event.length) parts.push(t.event.map(dateText).join(", "));
  return parts.join(" · ");
}

const UNIT_WORD: Record<string, string> = {
  s: "second", min: "minute", h: "hour", d: "day", wk: "week", mo: "month", a: "year",
};

export function dosageText(d: any): string {
  if (!isObj(d)) return "";
  if (typeof d.text === "string" && d.text) return d.text;
  const dr = Array.isArray(d.doseAndRate) ? d.doseAndRate[0] : null;
  const dose = dr ? quantityText(dr.doseQuantity) || rangeText(dr.doseRange) : "";
  return [dose, ccText(d.route), timingText(d.timing), d.asNeededBoolean ? "as needed" : ccText(d.asNeededCodeableConcept)]
    .filter(Boolean)
    .join(" · ");
}

/* ------------------------------------------------------------------------------------------ */
/* Lossless generic formatter                                                                   */
/* ------------------------------------------------------------------------------------------ */

const DATE_RE = /^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?)?)?$/;
/** Binary-ish payloads above this many characters are summarised (full value: JSON viewer). */
export const BINARY_SUMMARY_CHARS = 512;

const S = (...k: string[]) => new Set(["id", "extension", ...k]);
const CC_KEYS = S("coding", "text");
const CODING_KEYS = S("system", "version", "code", "display", "userSelected");
const QTY_KEYS = S("value", "comparator", "unit", "system", "code", "currency");
const PERIOD_KEYS = S("start", "end");
const REF_KEYS = S("reference", "display", "type", "identifier");

export interface FormatOpts {
  /** Resolver used for Reference values; when absent references render unresolved. */
  refVM?: (ref: any) => import("./types.ts").RefVM;
  /** Path of the value (used to label nested facts). */
  path?: string;
}

/** Format any FHIR JSON value losslessly. Returns null for absent / empty values. */
export function formatValue(v: unknown, opts: FormatOpts = {}, key = ""): FactValue | null {
  if (isEmpty(v)) return null;
  if (typeof v === "string") return formatString(v, key);
  if (typeof v === "number") return { kind: "number", text: intFmtMaybe(v), value: v };
  if (typeof v === "boolean") return { kind: "boolean", text: v ? "Yes" : "No", value: v };
  if (Array.isArray(v)) {
    const items = v.map((x) => formatValue(x, opts, key)).filter((x): x is FactValue => x != null);
    if (items.length === 0) return null;
    return items.length === 1 ? items[0]! : { kind: "list", items };
  }
  if (isObj(v)) return formatObject(v, opts, key);
  return { kind: "text", text: String(v) };
}

function formatString(s: string, key: string): FactValue {
  if (key === "data" && s.length > BINARY_SUMMARY_CHARS) {
    return { kind: "binary", text: `${intFmt.format(s.length)} characters`, contentType: "", bytes: s.length };
  }
  if (DATE_RE.test(s) && /^\d{4}-\d{2}/.test(s)) return { kind: "date", text: dateText(s), iso: s };
  if (s.includes("\n") || s.length > 160) return { kind: "multiline", text: s };
  const mono = /^(urn:|https?:\/\/)/.test(s) || key === "id" || key === "url" || key === "system";
  return mono ? { kind: "text", text: s, mono: true } : { kind: "text", text: s };
}

/** Generic struct: one fact per non-empty key (extensions rendered as labelled facts). */
export function structFacts(o: Record<string, any>, opts: FormatOpts = {}, skip: ReadonlySet<string> = new Set()): Fact[] {
  const facts: Fact[] = [];
  const base = opts.path ? `${opts.path}.` : "";
  for (const k of Object.keys(o)) {
    if (skip.has(k) || isEmpty(o[k])) continue;
    if (k === "extension" || k === "modifierExtension") {
      facts.push(...extensionFacts(o[k], opts, k === "modifierExtension", `${base}${k}`));
      continue;
    }
    const value = formatValue(o[k], { ...opts, path: `${base}${k}` }, k);
    if (value) facts.push({ label: humanizeKey(k), value, path: `${base}${k}` });
  }
  return facts;
}

/** Facts for an `extension` / `modifierExtension` array (recursive for complex extensions). */
export function extensionFacts(exts: unknown, opts: FormatOpts = {}, modifier = false, path = "extension"): Fact[] {
  if (!Array.isArray(exts)) return [];
  const out: Fact[] = [];
  for (const e of exts) {
    if (!isObj(e)) continue;
    const url = typeof e.url === "string" ? e.url : "";
    const valueKey = Object.keys(e).find((k) => k.startsWith("value"));
    const rest: Record<string, any> = {};
    for (const k of Object.keys(e)) if (k !== "url" && k !== valueKey) rest[k] = e[k];
    const nested = structFacts(rest, { ...opts, path });
    const val = valueKey ? formatValue(e[valueKey], { ...opts, path: `${path}.${valueKey}` }, valueKey) : null;
    let value: FactValue | null;
    if (val && nested.length) value = { kind: "struct", facts: [{ label: "Value", value: val }, ...nested] };
    else value = val ?? (nested.length ? { kind: "struct", facts: nested } : null);
    if (!value) value = { kind: "text", text: "(no value)" };
    const fact: Fact = { label: extensionLabel(url), value, path, url };
    if (modifier) {
      fact.modifier = true;
      fact.tone = "warn";
    }
    out.push(fact);
  }
  return out;
}

/** Extensions present on a recognised datatype are appended to its struct facts. */
function withExtras(base: FactValue, o: Record<string, any>, opts: FormatOpts, handled: ReadonlySet<string>): FactValue {
  const extraKeys = keysOf(o).filter((k) => !handled.has(k));
  if (extraKeys.length === 0) return base;
  const extra = structFacts(Object.fromEntries(extraKeys.map((k) => [k, o[k]])), opts);
  if (base.kind === "struct") return { ...base, facts: [...base.facts, ...extra] };
  return { kind: "struct", text: "text" in base ? String((base as any).text) : undefined, facts: [{ label: "Value", value: base }, ...extra] };
}

function formatObject(o: Record<string, any>, opts: FormatOpts, key: string): FactValue | null {
  const keys = keysOf(o);
  if (keys.length === 0) return null;

  // Reference
  if (
    onlyKeys(o, REF_KEYS) &&
    (typeof o.reference === "string" || typeof o.display === "string") &&
    (o.type == null || typeof o.type === "string") &&
    (o.identifier == null || isObj(o.identifier))
  ) {
    const ref = opts.refVM
      ? opts.refVM(o)
      : {
          reference: typeof o.reference === "string" ? o.reference : "",
          display: typeof o.display === "string" ? o.display : "",
          targetKey: null,
          targetType: typeof o.type === "string" ? o.type : "",
          targetTitle: "",
        };
    const extra = structFacts(o, opts, new Set(["reference", "display"]));
    return { kind: "ref", ref: extra.length ? { ...ref, extra } : ref };
  }
  // CodeableConcept
  if (onlyKeys(o, CC_KEYS) && (Array.isArray(o.coding) || typeof o.text === "string") && (o.text == null || typeof o.text === "string")) {
    const codingsOk = (Array.isArray(o.coding) ? o.coding : []).every((c: any) => isObj(c) && onlyKeys(c, CODING_KEYS) && isEmpty(c.extension) && isEmpty(c.id));
    if (codingsOk) {
      return withExtras({ kind: "code", text: ccText(o), codings: codingsVM(o) }, o, opts, new Set(["coding", "text"]));
    }
  }
  // Coding
  if (
    onlyKeys(o, CODING_KEYS) &&
    (typeof o.code === "string" || typeof o.display === "string") &&
    (o.code == null || typeof o.code === "string") &&
    (o.system == null || typeof o.system === "string")
  ) {
    return withExtras({ kind: "code", text: ccText(o), codings: codingsVM(o) }, o, opts, CODING_KEYS_NO_EXT);
  }
  // Quantity / Age / Duration / Money / SimpleQuantity
  if (
    onlyKeys(o, QTY_KEYS) &&
    (typeof o.value === "number" || typeof o.comparator === "string") &&
    ["unit", "system", "code", "currency", "comparator"].every((k) => o[k] == null || typeof o[k] === "string")
  ) {
    const q: Extract<FactValue, { kind: "quantity" }> = { kind: "quantity", text: quantityText(o) };
    if (typeof o.value === "number") q.value = o.value;
    if (typeof o.comparator === "string") q.comparator = o.comparator;
    if (typeof o.unit === "string") q.unit = o.unit;
    else if (typeof o.currency === "string") q.unit = o.currency;
    if (typeof o.system === "string") q.system = o.system;
    if (typeof o.code === "string") q.code = o.code;
    return withExtras(q, o, opts, new Set(["value", "comparator", "unit", "system", "code", "currency"]));
  }
  // Period
  if (onlyKeys(o, PERIOD_KEYS) && (typeof o.start === "string" || typeof o.end === "string") && (o.start == null || typeof o.start === "string") && (o.end == null || typeof o.end === "string")) {
    const iso = [o.start ?? "", o.end ?? ""].join("/");
    return withExtras({ kind: "date", text: fmtPeriod(o as any), iso }, o, opts, PERIOD_KEYS_NO_EXT);
  }
  // Range
  if (onlyKeys(o, S("low", "high")) && (o.low || o.high)) {
    return { kind: "struct", text: rangeText(o), facts: structFacts(o, opts) };
  }
  // Ratio
  if (onlyKeys(o, S("numerator", "denominator")) && (o.numerator || o.denominator)) {
    return { kind: "struct", text: `${quantityText(o.numerator) || "?"} / ${quantityText(o.denominator) || "1"}`, facts: structFacts(o, opts) };
  }
  // HumanName
  if (onlyKeys(o, S("use", "text", "family", "given", "prefix", "suffix", "period")) && (o.family || o.given || (o.text && (key === "name" || o.use)))) {
    return { kind: "struct", text: humanNameText(o), facts: structFacts(o, opts) };
  }
  // Address
  if (onlyKeys(o, S("use", "type", "text", "line", "city", "district", "state", "postalCode", "country", "period")) && (o.line || o.city || o.state || o.postalCode || o.country)) {
    return { kind: "struct", text: addressText(o), facts: structFacts(o, opts) };
  }
  // ContactPoint
  if (onlyKeys(o, S("system", "value", "use", "rank", "period")) && typeof o.value === "string" && CONTACT_SYSTEMS.has(String(o.system ?? ""))) {
    const text = `${o.value}${o.use ? ` (${o.use})` : ""}`;
    return { kind: "struct", text: `${o.system}: ${text}`, facts: structFacts(o, opts) };
  }
  // Identifier
  if (onlyKeys(o, S("use", "type", "system", "value", "period", "assigner")) && o.value != null) {
    const typeLabel = ccText(o.type) || systemLabel(String(o.system ?? ""));
    return { kind: "struct", text: typeLabel ? `${o.value} (${typeLabel})` : String(o.value), facts: structFacts(o, opts) };
  }
  // Attachment
  if (onlyKeys(o, S("contentType", "language", "data", "url", "size", "hash", "title", "creation", "height", "width", "frames", "duration", "pages")) && (o.contentType || o.data || o.url)) {
    const facts = structFacts(o, opts, new Set(["data"]));
    if (typeof o.data === "string") {
      facts.unshift({
        label: "Data",
        value: { kind: "binary", text: `${o.contentType ?? "binary"} · ${intFmt.format(Math.floor((o.data.length * 3) / 4))} bytes`, contentType: String(o.contentType ?? ""), bytes: Math.floor((o.data.length * 3) / 4) },
        path: opts.path ? `${opts.path}.data` : "data",
      });
    }
    return { kind: "struct", text: [o.title, o.contentType, o.url].filter(Boolean).join(" · "), facts };
  }
  // Annotation
  if (onlyKeys(o, S("text", "time", "authorString", "authorReference")) && typeof o.text === "string" && keys.length > 1) {
    return { kind: "struct", text: o.text, facts: structFacts(o, opts) };
  }
  // Timing
  if (onlyKeys(o, S("event", "repeat", "code", "modifierExtension")) && (o.repeat || o.event || o.code)) {
    return { kind: "struct", text: timingText(o), facts: structFacts(o, opts) };
  }
  // Dosage (text is the authoritative summary when present)
  if ("doseAndRate" in o || ("timing" in o && ("route" in o || "text" in o || "sequence" in o))) {
    return { kind: "struct", text: dosageText(o), facts: structFacts(o, opts) };
  }
  // Generic backbone element / unknown complex type
  return { kind: "struct", facts: structFacts(o, opts) };
}

const CODING_KEYS_NO_EXT = new Set(["system", "version", "code", "display", "userSelected"]);
const PERIOD_KEYS_NO_EXT = new Set(["start", "end"]);
const CONTACT_SYSTEMS = new Set(["phone", "fax", "email", "pager", "url", "sms", "other"]);

/** Plain-text rendering of a FactValue (search index, aria labels, copy). */
export function factValueText(v: FactValue): string {
  switch (v.kind) {
    case "ref":
      return v.ref.targetTitle || v.ref.display || v.ref.reference;
    case "list":
      return v.items.map(factValueText).join(", ");
    case "struct":
      return v.text ?? v.facts.map((f) => `${f.label}: ${factValueText(f.value)}`).join("; ");
    default:
      return v.text;
  }
}
