/**
 * web/core/viewer/fhir-inspect/template-kit.ts — Shared, lossless building blocks for resource
 * templates (tables, choice[x] elements, status pills, notes, extensions, reference lists).
 *
 * Every helper here follows the "nothing hidden" rule: it consumes a path only when what it
 * returns shows EVERY leaf under that path (values go through the lossless `formatValue` /
 * `structFacts` formatters; row keys without a column land in an "Other" column; extensions
 * keep their URL on the fact).
 *
 * Conventions:
 *  - Fact helpers take `(ctx, label, pathOrSuffix, tone?)`, mirroring `ctx.fact(label, path)`.
 *  - Paths are dotted, without array indices (as in DetailCtx).
 *  - Choice elements are named by their base (`"effective"` → effectiveDateTime,
 *    effectivePeriod…). The bare base key is accepted too, because R5 often turns an R4 choice
 *    into a single element (`Dosage.asNeeded`, `Ingredient.item`).
 *
 * Pure TS: ZERO React, ZERO DOM, ZERO HTML strings.
 */
import {
  ccKey,
  ccText,
  extensionFacts,
  factValueText,
  formatValue,
  humanizeKey,
  isEmpty,
  isObj,
  statusVM,
  structFacts,
  type FormatOpts,
} from "./datatypes.ts";
import type { DetailCtx, Fact, FactValue, RefVM, SectionVM, SummaryParts, TableVM, Tone } from "./types.ts";

/* ------------------------------------------------------------------------------------------ */
/* Basics                                                                                       */
/* ------------------------------------------------------------------------------------------ */

/** `undefined`/`null` → [], array → itself, anything else → [it]. */
export const arr = (v: unknown): any[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Append the non-null items (facts, sections…) to `out`; returns `out`. */
export function push<T>(out: T[], ...xs: (T | null | undefined)[]): T[] {
  for (const x of xs) if (x != null) out.push(x);
  return out;
}

/** Formatter options bound to the ctx's reference resolver. */
export const fmtOpts = (ctx: DetailCtx, path?: string): FormatOpts => ({ refVM: (r: any) => ctx.refVM(r), path });

/** Lossless format of an arbitrary value (references become pills). Does NOT consume. */
export function fmt(ctx: DetailCtx, v: unknown, key = "", path?: string): FactValue | null {
  return formatValue(v, fmtOpts(ctx, path), key);
}

/** Merge several values into one: none → null, one → itself, many → flat list. */
export function mergeValues(values: readonly (FactValue | null | undefined)[]): FactValue | null {
  const items: FactValue[] = [];
  for (const v of values) {
    if (!v) continue;
    if (v.kind === "list") items.push(...v.items);
    else items.push(v);
  }
  if (items.length === 0) return null;
  return items.length === 1 ? items[0]! : { kind: "list", items };
}

/** A struct showing every key of `o` with `text` as its one-line summary. */
export function textStruct(o: unknown, text: string, opts: FormatOpts, key = ""): FactValue | null {
  if (isEmpty(o)) return null;
  if (!isObj(o) || !text) return formatValue(o, opts, key);
  return { kind: "struct", text, facts: structFacts(o, opts) };
}

/** Join the non-empty parts with " · ". */
export const joinText = (...parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(" · ");

/* ------------------------------------------------------------------------------------------ */
/* Summaries (cheap: no consumption, safe for 400k+ resources)                                  */
/* ------------------------------------------------------------------------------------------ */

type Loose<T> = { [K in keyof T]?: T[K] | null | "" };

/** SummaryParts with empty / null / undefined parts dropped, so templates can assign inline. */
export function summary(parts: { title: string } & Loose<Omit<SummaryParts, "title">>): SummaryParts {
  const out: SummaryParts = { title: parts.title };
  for (const k of ["subtitle", "status", "date", "headline", "group", "numeric"] as const) {
    const v = parts[k];
    if (v != null && v !== "") (out as any)[k] = v;
  }
  return out;
}

/** High-volume grouping key from a CodeableConcept ("system|code" + label). */
export function codeGroup(cc: unknown): SummaryParts["group"] | undefined {
  const key = ccKey(cc);
  return key ? { key, label: ccText(cc) || key } : undefined;
}

/* ------------------------------------------------------------------------------------------ */
/* Choice elements                                                                              */
/* ------------------------------------------------------------------------------------------ */

/** Non-empty keys of `o` realising `base[x]` (e.g. onsetDateTime, onsetAge), plus bare `base`. */
export function choiceKeys(o: unknown, base: string): string[] {
  if (!isObj(o)) return [];
  const out: string[] = [];
  for (const k of Object.keys(o)) {
    if (isEmpty(o[k])) continue;
    if (k === base || (k.length > base.length && k.startsWith(base) && /[A-Z]/.test(k.charAt(base.length)))) out.push(k);
  }
  return out;
}

/** First realised value of `base[x]` (summary-safe: no consumption). */
export function choiceOf(o: unknown, base: string): any {
  const k = choiceKeys(o, base)[0];
  return k && isObj(o) ? o[k] : undefined;
}

/** One fact per realised top-level `base[x]` key (normally exactly one). */
export function choiceFacts(ctx: DetailCtx, label: string, base: string, tone?: Tone): Fact[] {
  const out: Fact[] = [];
  for (const k of choiceKeys(ctx.resource, base)) push(out, ctx.fact(label, k, tone));
  return out;
}

/**
 * One fact for an element that is split in R4 and a CodeableReference in R5:
 * `reasonCode` + `reasonReference` (R4) and/or `reason: [{concept, reference}]` (R5).
 */
export function codeableRefFact(ctx: DetailCtx, label: string, base: string, tone?: Tone): Fact | null {
  const keys = [`${base}Code`, `${base}CodeableConcept`, `${base}Reference`, base].filter((k) => !isEmpty(ctx.peek(k)));
  if (keys.length === 0) return null;
  const values: (FactValue | null)[] = [];
  for (const k of keys) {
    const items = arr(ctx.peek(k));
    const isCodeableRef = items.every(
      (x) => isObj(x) && Object.keys(x).every((y) => y === "concept" || y === "reference") && (x.concept || x.reference),
    );
    if (k === base && isCodeableRef) {
      ctx.take(k);
      for (const x of items) values.push(fmt(ctx, x.concept, "concept", `${k}.concept`), fmt(ctx, x.reference, "reference", `${k}.reference`));
    } else values.push(ctx.value(k));
  }
  const value = mergeValues(values);
  if (!value) return null;
  const f: Fact = { label, value, path: base };
  if (tone) f.tone = tone;
  return f;
}

/* ------------------------------------------------------------------------------------------ */
/* Common facts                                                                                 */
/* ------------------------------------------------------------------------------------------ */

/**
 * Status as a toned pill (raw code kept). CodeableConcept statuses keep their codings and get
 * the tone on the fact instead.
 */
export function statusFact(ctx: DetailCtx, label: string, path: string, tone?: Tone): Fact | null {
  const v = ctx.peek(path);
  if (typeof v === "string" && v) {
    ctx.take(path);
    const s = statusVM(v)!;
    return { label, value: { kind: "pill", text: s.text, tone: tone ?? s.tone, raw: v }, path };
  }
  const s = statusVM(v);
  return ctx.fact(label, path, tone ?? s?.tone);
}

/** Long free text as a multiline fact; any other shape falls back to the lossless formatter. */
export function textFact(ctx: DetailCtx, label: string, path: string, tone?: Tone): Fact | null {
  const v = ctx.peek(path);
  if (typeof v === "string" && v) {
    ctx.take(path);
    const f: Fact = { label, value: { kind: "multiline", text: v }, path };
    if (tone) f.tone = tone;
    return f;
  }
  return ctx.fact(label, path, tone);
}

/** Annotation list: text-only notes as multiline text, richer ones as lossless structs. */
export function notesFact(ctx: DetailCtx, label = "Notes", path = "note"): Fact | null {
  const items = arr(ctx.peek(path)).filter((n) => !isEmpty(n));
  if (items.length === 0) return null;
  ctx.take(path);
  const value = mergeValues(
    items.map((n) =>
      isObj(n) && typeof n.text === "string" && Object.keys(n).every((k) => k === "text")
        ? ({ kind: "multiline", text: n.text } as FactValue)
        : fmt(ctx, n, path, path),
    ),
  );
  return value ? { label, value, path } : null;
}

/**
 * Facts for ONE backbone object at `path`: the listed `[label, key, tone?]` first (a key ending
 * in `*` is a choice base), then every other non-empty key with a generic label. Pass `obj`
 * to render one instance of a repeating element — then call it for EVERY instance, since the
 * consumed `path.key` covers all of them.
 */
export function objectFacts(
  ctx: DetailCtx,
  path: string,
  spec: ReadonlyArray<readonly [label: string, key: string, tone?: Tone]>,
  obj: unknown = ctx.peek(path),
): Fact[] {
  if (isEmpty(obj)) return [];
  if (!isObj(obj)) {
    ctx.take(path);
    const v = fmt(ctx, obj, path.split(".").pop(), path);
    return v ? [{ label: humanizeKey(path.split(".").pop() ?? path), value: v, path }] : [];
  }
  const out: Fact[] = [];
  const handled = new Set<string>();
  for (const [label, key, tone] of spec) {
    const keys = key.endsWith("*") ? choiceKeys(obj, key.slice(0, -1)) : isEmpty(obj[key]) ? [] : [key];
    for (const k of keys) {
      if (handled.has(k)) continue;
      handled.add(k);
      ctx.take(`${path}.${k}`);
      const v = fmt(ctx, obj[k], k, `${path}.${k}`);
      if (!v) continue;
      const f: Fact = { label, value: v, path: `${path}.${k}` };
      if (tone) f.tone = tone;
      out.push(f);
    }
  }
  const rest: Record<string, any> = {};
  for (const k of Object.keys(obj)) if (!handled.has(k) && !isEmpty(obj[k])) rest[k] = obj[k];
  if (Object.keys(rest).length) {
    out.push(...structFacts(rest, fmtOpts(ctx, path)));
    for (const k of Object.keys(rest)) ctx.take(`${path}.${k}`);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* Extensions                                                                                   */
/* ------------------------------------------------------------------------------------------ */

export interface ExtOpts {
  tone?: Tone;
  /**
   * Relabel sub-extensions of complex extensions: sub-URL (exact or `/suffix`) → label. When
   * given, the struct text joins the sub-values ("5000 cGy · 25").
   */
  subLabels?: Readonly<Record<string, string>>;
  /** Custom one-line summary text for a complex extension struct (all sub-facts stay intact). */
  text?: string | ((ext: any) => string);
}

function normExtOpts(opts?: Tone | ExtOpts): ExtOpts {
  return typeof opts === "string" ? { tone: opts } : (opts ?? {});
}

function extFactsOf(ctx: DetailCtx, exts: any[], label: string, rawOpts?: Tone | ExtOpts): Fact[] {
  const opts = normExtOpts(rawOpts);
  const subs = opts.subLabels ? Object.entries(opts.subLabels) : [];
  return extensionFacts(exts, fmtOpts(ctx, "extension")).map((f, idx) => {
    let out: Fact = { ...f, label };
    if (opts.tone) out.tone = opts.tone;
    if (out.value.kind === "struct") {
      const facts = subs.length
        ? out.value.facts.map((sf) => {
            const hit = subs.find(([url]) => sf.url === url || sf.url?.endsWith(`/${url}`));
            return hit ? { ...sf, label: hit[1] } : sf;
          })
        : out.value.facts;
      const customText = typeof opts.text === "function" ? opts.text(exts[idx]) : opts.text;
      const text = customText || (subs.length ? facts.map((x) => factValueText(x.value)).filter(Boolean).join(" · ") : out.value.text);
      out = { ...out, value: text ? { kind: "struct", text, facts } : { kind: "struct", facts } };
    }
    return out;
  });
}

/** The FIRST top-level extension matching `urlOrSuffix`, relabelled (URL kept on the fact). */
export function extFact(ctx: DetailCtx, label: string, urlOrSuffix: string, opts?: Tone | ExtOpts): Fact | null {
  const e = ctx.ext(urlOrSuffix);
  return e ? (extFactsOf(ctx, [e], label, opts)[0] ?? null) : null;
}

/** EVERY top-level extension matching `urlOrSuffix`, relabelled (URL kept on each fact). */
export function extFacts(ctx: DetailCtx, label: string, urlOrSuffix: string, opts?: Tone | ExtOpts): Fact[] {
  return extFactsOf(ctx, ctx.exts(urlOrSuffix), label, opts);
}

/* ------------------------------------------------------------------------------------------ */
/* References                                                                                   */
/* ------------------------------------------------------------------------------------------ */

/**
 * Reference list at `path` as section pills ("Results (3)") when every item is a plain
 * Reference; otherwise a section with one lossless fact. Consumes `path`.
 */
export function refSection(ctx: DetailCtx, title: string, path: string): SectionVM | null {
  const raw = arr(ctx.peek(path)).filter((x) => !isEmpty(x));
  if (raw.length === 0) return null;
  const vals = raw.map((r) => fmt(ctx, r, path, path));
  if (vals.every((v) => v?.kind === "ref")) {
    ctx.take(path);
    const refs: RefVM[] = vals.map((v) => (v as Extract<FactValue, { kind: "ref" }>).ref);
    return { title: `${title} (${refs.length})`, refs };
  }
  const f = ctx.fact(title, path);
  return f ? { title, facts: [f] } : null;
}

/* ------------------------------------------------------------------------------------------ */
/* Tables                                                                                       */
/* ------------------------------------------------------------------------------------------ */

export interface Col {
  label: string;
  /**
   * Element names inside each row; `"base*"` means the choice element `base[x]` (bare `base`
   * included). A function picks keys per row.
   */
  keys: readonly string[] | ((row: Record<string, any>) => string[]);
  /**
   * Optional custom cell for ONE matched key. Must stay lossless (show every leaf of `value`);
   * return null to fall back to the default formatter.
   */
  cell?: (value: any, key: string, row: Record<string, any>, opts: FormatOpts) => FactValue | null;
}

/** Shorthand column descriptor: `col("Dose #", "doseNumber*")`. */
export const col = (label: string, ...keys: string[]): Col => ({ label, keys });

/** Placeholder for an empty cell. */
export const EMPTY_CELL: FactValue = { kind: "text", text: "" };

function rowKeys(row: Record<string, any>, c: Col): string[] {
  const names = typeof c.keys === "function" ? c.keys(row) : c.keys;
  const out: string[] = [];
  for (const k of names) {
    for (const key of k.endsWith("*") ? choiceKeys(row, k.slice(0, -1)) : isEmpty(row[k]) ? [] : [k]) {
      if (!out.includes(key)) out.push(key);
    }
  }
  return out;
}

/**
 * Table over `rows` (items of the repeating element at `path`). Every non-empty key of every
 * row is shown: mapped columns first, the rest (id, extension, unknown/R5 elements) in an
 * "Other" column. Columns empty in every row are dropped. Returns null when there are no
 * object rows. Does NOT consume — use `tableSection`, or take the path yourself once you have
 * rendered every row.
 */
export function buildTable(ctx: DetailCtx, path: string, rows: readonly unknown[], cols: readonly Col[]): TableVM | null {
  const items = rows.filter((r) => !isEmpty(r));
  if (items.length === 0 || !items.some(isObj)) return null;
  const grid: (FactValue | null)[][] = [];
  const other: (FactValue | null)[] = [];
  for (const row of items) {
    if (!isObj(row)) {
      grid.push(cols.map(() => null));
      other.push(fmt(ctx, row, path, path));
      continue;
    }
    const used = new Set<string>();
    grid.push(
      cols.map((col) => {
        const keys = rowKeys(row, col).filter((k) => !used.has(k));
        const vals: Fact[] = [];
        for (const k of keys) {
          used.add(k);
          const opts = fmtOpts(ctx, `${path}.${k}`);
          const v = (col.cell ? col.cell(row[k], k, row, opts) : null) ?? formatValue(row[k], opts, k);
          if (v) vals.push({ label: humanizeKey(k), value: v, path: `${path}.${k}` });
        }
        if (vals.length === 0) return null;
        return vals.length === 1 ? vals[0]!.value : { kind: "struct", facts: vals };
      }),
    );
    const rest: Record<string, any> = {};
    for (const k of Object.keys(row)) if (!used.has(k) && !isEmpty(row[k])) rest[k] = row[k];
    const restFacts = Object.keys(rest).length ? structFacts(rest, fmtOpts(ctx, path)) : [];
    other.push(restFacts.length ? { kind: "struct", facts: restFacts } : null);
  }
  const keep = cols.map((_, i) => grid.some((r) => r[i] != null));
  const hasOther = other.some((o) => o != null);
  const columns = cols.filter((_, i) => keep[i]).map((c) => c.label);
  if (hasOther) columns.push("Other");
  if (columns.length === 0) return null;
  return {
    columns,
    rows: grid.map((r, ri) => {
      const cells = r.filter((_, i) => keep[i]).map((c) => c ?? EMPTY_CELL);
      if (hasOther) cells.push(other[ri] ?? EMPTY_CELL);
      return cells;
    }),
  };
}

export interface TableOpts {
  tone?: Tone;
  /** Rows to render instead of `ctx.peek(path)` (e.g. one parent's nested array). */
  rows?: readonly unknown[];
  /** Consume `path` (default true). Set false when rendering one instance of a nested array. */
  consume?: boolean;
}

/** Section with a table over the repeating element at `path`; consumes the whole path. */
export function tableSection(ctx: DetailCtx, path: string, title: string, cols: readonly Col[], opts: TableOpts = {}): SectionVM | null {
  const table = buildTable(ctx, path, opts.rows ?? arr(ctx.peek(path)), cols);
  if (!table) return null;
  if (opts.consume !== false) ctx.take(path);
  const s: SectionVM = { title, table };
  if (opts.tone) s.tone = opts.tone;
  return s;
}
