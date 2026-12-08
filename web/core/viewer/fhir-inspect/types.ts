/**
 * web/core/viewer/fhir-inspect/types.ts — View-model contract for the Universal FHIR Inspector.
 *
 * Pure data: every VM produced here is plain JSON-like objects (strings, numbers, booleans,
 * arrays, objects). ZERO React, ZERO DOM, ZERO HTML strings.
 *
 * "Nothing hidden" invariant: every leaf primitive of a resource must appear somewhere in its
 * ResourceDetail — in a template fact/section, in the residual "Other fields" tree, or in the
 * extension trees. Formatters therefore keep raw values (iso dates, codes, systems, numbers)
 * next to their human-friendly text.
 */

export type Tone = "ok" | "warn" | "alert" | "brand" | "muted" | "neutral";

export type Category =
  | "patient"
  | "problems"
  | "medications"
  | "results"
  | "orders"
  | "devices"
  | "documents"
  | "coverage"
  | "other";

/** One coding of a CodeableConcept / Coding, with a short human label for its system. */
export interface CodingVM {
  system: string;
  systemLabel: string;
  code: string;
  display: string;
  version?: string;
  userSelected?: boolean;
  /** True when the system is a widely used terminology (LOINC, SNOMED CT, RxNorm, …). */
  wellKnown?: boolean;
}

/** A resolved (or unresolved) intra-bundle reference, rendered as a clickable pill. */
export interface RefVM {
  /** The literal reference string (may be empty for display-only / identifier references). */
  reference: string;
  /** Reference.display, if any. */
  display: string;
  /** Key of the target entry in the BundleIndex, or null when not in the bundle. */
  targetKey: string | null;
  /** Target resourceType (from the target, or parsed from the reference string). */
  targetType: string;
  /** Human title of the resolved target (empty when unresolved). */
  targetTitle: string;
  /** Any other Reference keys (identifier, type, extension) rendered losslessly. */
  extra?: Fact[];
}

export type FactValue =
  | { kind: "text"; text: string; mono?: boolean }
  /** Long free text (notes, descriptions) — rendered with preserved line breaks. */
  | { kind: "multiline"; text: string }
  /** A date / dateTime / instant: `text` is friendly, `iso` is the raw FHIR value. */
  | { kind: "date"; text: string; iso: string }
  | { kind: "number"; text: string; value: number }
  | { kind: "boolean"; text: string; value: boolean }
  /** CodeableConcept / Coding / code: `text` is the best label, codings carry system+code. */
  | { kind: "code"; text: string; codings: CodingVM[] }
  /** Quantity-like: `text` is "≥5.4 mg/dL", raw parts kept. */
  | {
      kind: "quantity";
      text: string;
      value?: number;
      comparator?: string;
      unit?: string;
      system?: string;
      code?: string;
    }
  /** A status-like value shown as a coloured pill; `raw` keeps the source primitive (code / boolean). */
  | { kind: "pill"; text: string; tone: Tone; raw?: string | number | boolean }
  | { kind: "ref"; ref: RefVM }
  | { kind: "link"; text: string; href: string }
  /** Binary payload (Attachment.data, Signature.data): never inlined, size + type only. */
  | { kind: "binary"; text: string; contentType: string; bytes: number }
  | { kind: "list"; items: FactValue[] }
  /**
   * Nested structured object. When `text` is set (e.g. HumanName, Address, Identifier, Dosage,
   * Range) the UI shows `text` and offers the full `facts` on demand; otherwise facts render as
   * a nested definition list.
   */
  | { kind: "struct"; facts: Fact[]; text?: string };

export interface Fact {
  label: string;
  value: FactValue;
  /** Optional FHIR path the fact came from (tooltips / debugging). */
  path?: string;
  /** Full extension URL when the fact renders an extension. */
  url?: string;
  /** True when the fact renders a modifierExtension. */
  modifier?: boolean;
  tone?: Tone;
}

export interface TableVM {
  columns: string[];
  rows: FactValue[][];
}

/** A titled block inside a resource card: facts, a table, free text, and/or nested blocks. */
export interface SectionVM {
  title: string;
  tone?: Tone;
  facts?: Fact[];
  table?: TableVM;
  text?: string;
  /** Section narrative (e.g. Composition.section.text) — raw XHTML; React extracts text safely. */
  narrative?: { status: string; xhtml: string };
  children?: SectionVM[];
  /** Pills shown under the section title (e.g. Composition.section.entry). */
  refs?: RefVM[];
}

export interface StatusVM {
  text: string;
  tone: Tone;
}

/**
 * Cheap per-resource summary computed for EVERY entry (must stay O(size of resource)).
 * Detail VMs are only built when a card is expanded.
 */
export interface ResourceSummary {
  key: string;
  resourceType: string;
  id: string;
  fullUrl: string;
  category: Category;
  title: string;
  subtitle?: string;
  status?: StatusVM;
  /** Friendly date + raw iso used for sorting / spans. */
  date?: { text: string; iso: string };
  /** One-line key value (e.g. "128 mg/dL", "Permit · Treatment", "$30 copay"). */
  headline?: string;
  /** High-volume grouping key (e.g. "http://loinc.org|99504-3") and its label. */
  group?: { key: string; label: string };
  /** Numeric value for code-group stats (Observation.valueQuantity etc.). */
  numeric?: { value: number; unit: string };
  derived: boolean;
  /** Count of distinct outgoing references (resolved or not). */
  refCount: number;
}

export interface ResourceDetail {
  summary: ResourceSummary;
  /** Key clinical facts (rendered as a 2-column definition grid). */
  facts: Fact[];
  /** Rich blocks: tables, outlines, provision trees… */
  sections: SectionVM[];
  /** Outgoing references found anywhere in the resource. */
  refsOut: { path: string; ref: RefVM }[];
  /** Resources in the bundle that reference this one. */
  refsIn: RefVM[];
  /** Everything not consumed by the template (collapsed "Other fields"). */
  other: Fact[];
  /** extension + `_primitive` extensions anywhere at top level (collapsed "Extensions"). */
  extensions: Fact[];
  /** modifierExtension — ALWAYS expanded, warning style. */
  modifierExtensions: Fact[];
  /** Resource.text narrative (raw XHTML string; React layer extracts text safely). */
  narrative?: { status: string; xhtml: string };
  /** Resource.contained, rendered recursively. */
  contained: ResourceDetail[];
}

/* ------------------------------------------------------------------------------------------ */
/* Template contract                                                                            */
/* ------------------------------------------------------------------------------------------ */

/** Lookup surface for templates (implemented by BundleIndex). */
export interface RefResolver {
  /** Resolve a Reference (or reference string) relative to `container` (for `#contained`). */
  resolve(ref: unknown, container?: any): any | null;
  /** Build a RefVM (resolved when possible). */
  refVM(ref: unknown, container?: any): RefVM;
  /** Short human title of any resource (uses the registered templates). */
  titleOf(resource: any): string;
}

/** Context for the cheap summary pass. Read-only: no consumption tracking. */
export interface SummaryCtx extends RefResolver {
  readonly resource: any;
}

export interface SummaryParts {
  title: string;
  subtitle?: string;
  status?: StatusVM;
  date?: { text: string; iso: string };
  headline?: string;
  group?: { key: string; label: string };
  numeric?: { value: number; unit: string };
}

/**
 * Context for the detail pass. Every accessor that READS a value also marks its path as
 * consumed; anything not consumed falls through to the residual "Other fields" tree.
 *
 * Paths are dotted field names from the resource root; array indices are NOT written
 * (`reaction.manifestation` covers every reaction's manifestation). The special form
 * `extension:<url>` consumes top-level extensions with that exact URL.
 *
 * RULE: only consume a path if what you render shows EVERY leaf under it. The datatype
 * formatters in datatypes.ts are lossless (unknown keys fall back to a struct), so
 * `ctx.fact(label, path)` / `ctx.value(path)` are always safe.
 */
export interface DetailCtx extends RefResolver {
  readonly resource: any;
  /** Mark paths consumed without reading them. */
  take(...paths: string[]): void;
  /** Read a value (dotted path, arrays flattened when traversed) WITHOUT consuming it. */
  peek(path: string): any;
  /** Read + consume. */
  get(path: string): any;
  /** Read + consume + format losslessly. Returns null when absent/empty. */
  value(path: string): FactValue | null;
  /** Read + consume + format as a labelled Fact. Returns null when absent/empty. */
  fact(label: string, path: string, tone?: Tone): Fact | null;
  /** Convenience: many facts at once, skipping absent ones. */
  facts(pairs: ReadonlyArray<readonly [label: string, path: string]>): Fact[];
  /** Read + consume a top-level extension by exact URL or URL suffix. */
  ext(urlOrSuffix: string): any | undefined;
  /** Read + consume every top-level extension whose URL matches (exact or suffix). */
  exts(urlOrSuffix: string): any[];
}

export interface DetailParts {
  facts: Fact[];
  sections?: SectionVM[];
}

export interface ResourceTemplate {
  /** Stable id, e.g. "condition". */
  id: string;
  /** resourceTypes this template handles. */
  types: readonly string[];
  /** Cheap: called for every resource in the bundle. Must NOT call ctx.take/get. */
  summarize(ctx: SummaryCtx): SummaryParts;
  /** Called only when a card is expanded. */
  detail(ctx: DetailCtx): DetailParts;
}
