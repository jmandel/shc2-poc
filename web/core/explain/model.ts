/**
 * web/core/explain/model.ts — Pure TypeScript domain logic for "How a card is packed".
 *
 * ZERO DOM, ZERO React, ZERO `node:*`. Every calculation can be tested headlessly in Bun.
 */
import {
  addDays,
  ccToKey,
  datePart,
  isTextOnlyKey,
  perDaySeries,
  textFromKey,
  timePart,
  type CodeableConcept,
  type CycleLog,
} from "../../../codecs/cycle-log/model-lib.ts";
import { CHECK_BYTES, parse } from "../../../src/card.ts";
import { STATUS } from "../../../src/host.ts";
import { bytesToDigits } from "../../../src/transport.ts";
import { HASH_CODEC_REF_BYTES, type ByteMap } from "../../site/shared/bytemap.ts";
import { TERMS } from "../../site/shared/terms.ts";
import {
  categoryName,
  fmtBits,
  fmtBytes,
  learningCurve,
  type CycleRow,
  type CycleSpan,
  type Trace,
  type TraceSymbol,
} from "../../site/shared/trace.ts";
import { readingText, type ReadingPart } from "../viewer/transform.ts";
import { unitLabel } from "../viewer/vocab.ts";

export const DEFAULT_PERSONA = "copper-iud";
export const ALL_SYMBOLS_PAGE = 250;
export const BYTE_MAP_STYLES = 12;
export const BYTE_MAP_LABEL_MIN = 6;

const utf8 = new TextEncoder();
const num = new Intl.NumberFormat("en-US");

export type TraceWithPool = Trace & {
  poolBytes?: number;
  poolMode?: "none" | "raw" | "huffman" | "deflate" | string;
  poolRawBytes?: number;
  poolStrings?: string[];
};

export interface DatedSpan {
  start: string;
  end: string;
  days: number;
}

export interface ExplainCard {
  persona: string;
  model: CycleLog;
  span: DatedSpan | null;
  modelJsonBytes: number;
  input: Uint8Array;
  card: Uint8Array;
  digits: string;
  trace: TraceWithPool;
  bundleBytes: number;
  bundleText: string;
  entries: number;
  encodeMs: number;
  decodeMs: number;
  spans: CycleSpan[];
  gloss: Map<string, string>;
  codecBytes: number;
  codecImports: number;
  byteMap: ByteMap;
  dayCosts: number[];
}

export interface QuickExampleData {
  persona: string;
  bleedDays: number;
  cardBytes: number;
}

export interface ExplainHashState {
  persona: string;
  day: number | null;
}

/** Parses `#p=<persona>&day=<n>` into a validated persona and optional day index. */
export function parseExplainHash(
  hash: string,
  validPersonas?: readonly string[],
): ExplainHashState {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const rawP = q.get("p");
  let persona = DEFAULT_PERSONA;
  if (rawP) {
    if (!validPersonas || validPersonas.includes(rawP)) {
      persona = rawP;
    }
  }
  let day: number | null = null;
  if (q.has("day")) {
    const parsed = Number(q.get("day"));
    if (Number.isFinite(parsed)) day = parsed;
  }
  return { persona, day };
}

/** Formats `#p=<persona>&day=<n>` for URL history state. */
export function formatExplainHash(persona: string, day: number): string {
  return `#p=${encodeURIComponent(persona)}&day=${day}`;
}

/** Picks the initial day to display: the requested day if in range, otherwise the first period onset or 0. */
export function resolveInitialDay(
  spans: readonly CycleSpan[],
  span: DatedSpan | null,
  requestedDay: number | null,
): number {
  const firstOnset = spans.find((c) => c.index >= 1)?.from ?? 0;
  const maxDays = span?.days ?? 0;
  if (
    requestedDay != null &&
    Number.isFinite(requestedDay) &&
    requestedDay >= 0 &&
    requestedDay < maxDays
  ) {
    return Math.round(requestedDay);
  }
  return firstOnset;
}

/** Clamps a day index to the valid `[0, days - 1]` range. */
export function clampDay(day: number, span: DatedSpan | null): number {
  const maxDay = Math.max(0, (span?.days ?? 1) - 1);
  if (!Number.isFinite(day)) return 0;
  return Math.max(0, Math.min(maxDay, Math.round(day)));
}

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

export const hex2 = (b: number): string => b.toString(16).padStart(2, "0");

export const bits2 = (cost256: number): string =>
  cost256 / 256 < 1 ? (cost256 / 256).toFixed(2) : fmtBits(cost256);

export function pctText(part: number, total: number): string {
  if (total <= 0) return "0%";
  const p = (100 * part) / total;
  return p < 1 ? "<1%" : `${Math.round(p)}%`;
}

export const dateOfSpan = (span: DatedSpan | null, d: number): string =>
  span ? addDays(span.start, d) : "";

export const catLabel = (cat: string): string =>
  cat === "reference"
    ? "Codec reference"
    : cat === "stringPool"
      ? "String pool"
      : cat === "check"
        ? "Check"
        : cat === "termination"
          ? "Range-coder termination"
          : categoryName(cat);

export const poolModeLabel = (mode?: string): string =>
  mode === "deflate"
    ? "Preset-dict DEFLATE"
    : mode === "huffman"
      ? "Static Huffman"
      : mode === "raw"
        ? "Raw UTF-8"
        : "Empty";

export function daysText(d: [number, number] | null, span: DatedSpan | null): string {
  if (!d) return "";
  return d[0] === d[1] ? `day ${d[0]} (${dateOfSpan(span, d[0])})` : `days ${d[0]}–${d[1]}`;
}

export interface GlossPart {
  text: string;
  gloss?: string;
}

const CONCEPT_RE = /(?:SNOMED CT|LOINC|RxNorm) ([\dA-Z]+(?:-\d)?)/g;

/**
 * Splits trace text into structured segments with optional concept glosses:
 * `"SNOMED CT 431416001"` becomes `{ text: "SNOMED CT 431416001", gloss: "Menstrual cramp" }`.
 */
export function glossParts(what: string, glossMap: ReadonlyMap<string, string>): GlossPart[] {
  if (!what) return [];
  const parts: GlossPart[] = [];
  let lastIndex = 0;
  let pendingPlain = "";
  CONCEPT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = CONCEPT_RE.exec(what)) !== null) {
    const id = match[1]!;
    const label = glossMap.get(id);
    if (!label) continue;
    const before = what.slice(lastIndex, match.index);
    pendingPlain += before;
    if (pendingPlain) {
      parts.push({ text: pendingPlain });
      pendingPlain = "";
    }
    parts.push({ text: match[0], gloss: label });
    lastIndex = match.index + match[0].length;
  }

  const tail = pendingPlain + what.slice(lastIndex);
  if (tail) parts.push({ text: tail });
  return parts;
}

/* ------------------------------------------------------------------ */
/* Series / Day / Cycle / Category domain helpers                      */
/* ------------------------------------------------------------------ */

export const SERIES_LABELS: [keyof CycleLog, string][] = [
  ["bleeding", TERMS.bleeding],
  ["volume", "Measured volume (mL)"],
  ["pain", "Pain"],
  ["mucus", "Cervical mucus"],
  ["ovulationTest", TERMS.ovulationTest],
  ["progesteroneTest", TERMS.progesteroneTest],
  ["pregnancyTest", TERMS.pregnancyTest],
  ["sex", "Sexual activity"],
  ["mood", "Mood"],
  ["energy", "Energy"],
  ["sleep", "Sleep"],
  ["pill", "Pill log"],
];

export interface DigitBlockRow {
  kind: "block" | "ellipsis";
  index?: number;
  digits?: string;
  hex?: string;
  omittedCount?: number;
}

export function digitBlockRows(card: Uint8Array, digits: string): DigitBlockRow[] {
  const nBlocks = Math.ceil(card.length / 7);
  const show = [0, 1, 2].filter((i) => i < nBlocks);
  if (nBlocks > 3) show.push(nBlocks - 1);
  let at = 0;
  const rows: DigitBlockRow[] = [];
  for (let i = 0; i < nBlocks; i++) {
    const bytes = card.subarray(i * 7, i * 7 + 7);
    const len = bytes.length === 7 ? 17 : bytesToDigits(bytes).length;
    const blockDigits = digits.slice(at, at + len);
    at += len;
    if (!show.includes(i)) continue;
    if (i === nBlocks - 1 && nBlocks > 4) {
      rows.push({ kind: "ellipsis", omittedCount: nBlocks - 4 });
    }
    rows.push({
      kind: "block",
      index: i + 1,
      digits: blockDigits,
      hex: [...bytes].map(hex2).join(" "),
    });
  }
  return rows;
}

export function inputModelCounts(m: CycleLog): string[] {
  const counts: string[] = [];
  const labelMap = new Map<string, string>([
    ...SERIES_LABELS.map(([k, l]) => [k as string, l] as [string, string]),
    ["symptoms", "Symptoms"],
    ["bbt", "Basal temperature"],
    ["skinTemp", "Skin temperature"],
    ["medications", "Medications"],
  ]);
  for (const s of perDaySeries(m)) {
    if (!labelMap.has(s.name)) continue;
    if (!s.entries.length) continue;
    const days = new Set(s.entries.map((e) => datePart(e.date))).size;
    const n = s.entries.length;
    const timed = s.entries.filter((e) => timePart(e.date) != null).length;
    counts.push(
      `${labelMap.get(s.name)}: ${
        n > days ? `${num.format(n)} entries on ${num.format(days)} days` : `${num.format(days)} days`
      }${timed ? `, ${timed === n ? "all" : num.format(timed)} with a time of day` : ""}`,
    );
  }
  if ((m.intervals ?? []).length) counts.push(`${TERMS.intervals}: ${m.intervals!.length} intervals`);
  if ((m.procedures ?? []).length) counts.push(`${TERMS.procedures}: ${m.procedures!.length}`);
  if ((m.custom ?? []).length) counts.push(`Custom series: ${m.custom!.length}`);
  if ((m.conditions ?? []).length) counts.push(`Reported conditions: ${m.conditions!.length}`);
  if ((m.answers ?? []).length) counts.push(`Screening answers: ${m.answers!.length}`);
  if (m.source) counts.push(`${TERMS.source}: ${m.source.name}`);
  if (m.exportedAt) counts.push(`Exported at: ${m.exportedAt}`);
  if (m.patient) counts.push("Identity: name and/or birth date");
  return counts;
}

/** Human-readable `[label, value]` pairs recorded in the input model on day `d`. */
export function dayFacts(
  model: CycleLog,
  span: DatedSpan | null,
  glossMap: ReadonlyMap<string, string>,
  d: number,
): [string, string][] {
  const m = model;
  const date = dateOfSpan(span, d);
  const out: [string, string][] = [];
  const nameKey = (k: string) => {
    if (isTextOnlyKey(k)) return textFromKey(k)!;
    return glossMap.get(k) ?? glossMap.get(k.slice(k.indexOf("|") + 1)) ?? k;
  };
  const name = (c: string | CodeableConcept): string => {
    if (typeof c === "string") return nameKey(c);
    if (c.text) return c.text;
    if ("coding" in c && c.coding?.[0]) return c.coding[0].display ?? nameKey(ccToKey(c));
    return nameKey(ccToKey(c));
  };
  const onDay = <T extends { date: string }>(arr: T[] | undefined) =>
    (arr ?? []).filter((e) => datePart(e.date) === date);
  const fmtAt = (dt: string) => {
    const t = timePart(dt);
    return t ? ` at ${t}` : "";
  };
  const entries = <T extends { date: string; value: unknown }>(
    arr: T[] | undefined,
    f: (v: unknown) => string,
  ) => onDay(arr).map((e) => `${f(e.value)}${fmtAt(e.date)}`).join("; ");
  const tempEntries = (
    arr:
      | { date: string; value: number; excluded?: boolean; excludeReason?: string | CodeableConcept }[]
      | undefined,
    unit: string,
  ) =>
    onDay(arr)
      .map(
        (e) =>
          `${e.value.toFixed(2)} ${unit === "Cel" ? "°C" : "°F"}${fmtAt(e.date)}${
            e.excluded ? ` (excluded${e.excludeReason ? `: ${name(e.excludeReason)}` : ""})` : ""
          }`,
      )
      .join("; ");

  for (const [k, label] of SERIES_LABELS) {
    const v = entries(m[k] as { date: string; value: unknown }[] | undefined, (x) =>
      k === "sleep"
        ? `${x} min`
        : typeof x === "object" && x !== null
          ? name(x as CodeableConcept)
          : String(x),
    );
    if (v) out.push([label, v]);
  }
  const sym = entries(m.symptoms as { date: string; value: string | CodeableConcept }[] | undefined, (v) =>
    name(v as string | CodeableConcept),
  );
  if (sym) out.push(["Symptoms", sym]);
  if (m.bbt?.entries) {
    const v = tempEntries(m.bbt.entries, m.bbt.unit);
    if (v) out.push(["Basal temperature", v]);
  }
  if (m.skinTemp?.entries) {
    const v = tempEntries(m.skinTemp.entries, m.skinTemp.unit);
    if (v) {
      out.push([
        m.skinTemp.kind === "deviation" ? "Skin temperature, from baseline" : "Skin temperature",
        v,
      ]);
    }
  }
  for (const x of onDay(m.answers)) {
    out.push([
      `Answer: ${x.question}`,
      typeof x.value === "object" && x.value !== null
        ? name(x.value as CodeableConcept)
        : String(x.value),
    ]);
  }
  const meds = onDay(m.medications)
    .map(
      (e) =>
        `${name(e.code)}${e.dose ? ` ${e.dose.value} ${unitLabel(e.dose.unit)}`.trimEnd() : ""} (${e.status})${fmtAt(e.date)}`,
    )
    .join("; ");
  if (meds) out.push(["Medications", meds]);
  for (const iv of m.intervals ?? []) {
    if (date >= iv.start && date <= iv.end) {
      out.push([
        TERMS.intervals,
        `${"kind" in iv ? iv.kind : `${name(iv.code)}: ${name(iv.value)}`}, ${iv.start}–${iv.end}`,
      ]);
    }
  }
  for (const p of onDay(m.procedures)) out.push(["Procedure", name(p.code)]);
  for (const c of m.custom ?? []) {
    if (c.valueType === "components") {
      const compDef = new Map(c.components.map((k) => [ccToKey(k.code), k]));
      const val = onDay(c.entries)
        .map((e) => {
          const parts: ReadingPart[] = e.components.map((cv) => {
            const k = compDef.get(ccToKey(cv.code));
            const key = ccToKey(cv.code);
            const text =
              k?.valueType === "quantity"
                ? `${cv.value} ${unitLabel(k.unit)}`.trim()
                : typeof cv.value === "object" && cv.value !== null
                  ? name(cv.value as CodeableConcept)
                  : String(cv.value);
            return {
              key,
              label: name(cv.code),
              text,
              num: k?.valueType === "quantity" ? (cv.value as number) : undefined,
              unit: k?.valueType === "quantity" ? k.unit : undefined,
            };
          });
          return `${readingText(parts)}${fmtAt(e.date)}`;
        })
        .join("; ");
      if (val) out.push([`Custom: ${name(c.code)}`, val]);
    } else {
      const val = entries(c.entries as { date: string; value: unknown }[], (v) =>
        c.valueType === "coded"
          ? name(v as string | CodeableConcept)
          : c.valueType === "quantity"
            ? `${v} ${unitLabel(c.unit)}`.trim()
            : String(v),
      );
      if (val) out.push([`Custom: ${name(c.code)}`, val]);
    }
  }
  const times: string[] = [];
  for (const x of onDay(m.answers)) {
    const t = timePart(x.date);
    if (t) times.push(`answer ${x.question} ${t}`);
  }
  for (const p of onDay(m.procedures)) {
    const t = timePart(p.date);
    if (t) times.push(`procedure ${name(p.code)} ${t}`);
  }
  if (times.length) out.push(["Times of day", times.join(", ")]);
  return out;
}

export interface DayBlocks {
  multiLabels: string[];
  hasTimed: boolean;
  symbols: TraceSymbol[];
}

/**
 * Whole-card blocks (multi-entry days and times of day) that day `d` draws on.
 */
export function blocksForDay(
  model: CycleLog,
  trace: Trace,
  span: DatedSpan | null,
  glossMap: ReadonlyMap<string, string>,
  d: number,
): DayBlocks {
  const date = dateOfSpan(span, d);
  const multi: string[] = [];
  const timed: string[] = [];
  const isSet = (name: string) =>
    name === "symptoms" ||
    name === "medications" ||
    (model.custom ?? []).some((c) => ccToKey(c.code) === name && c.valueType === "coded");

  for (const s of perDaySeries(model)) {
    const es = s.entries.filter((e) => datePart(e.date) === date);
    if (es.length > 1 && !(isSet(s.name) && es.every((e) => timePart(e.date) == null))) {
      multi.push(s.name);
    }
    if (es.some((e) => timePart(e.date) != null)) timed.push(s.name);
  }
  if ((model.answers ?? []).some((x) => datePart(x.date) === date && timePart(x.date) != null)) {
    timed.push("answers");
  }
  if ((model.procedures ?? []).some((p) => datePart(p.date) === date && timePart(p.date) != null)) {
    timed.push("procedures");
  }
  if (!multi.length && !timed.length) {
    return { multiLabels: [], hasTimed: false, symbols: [] };
  }

  const block = (re: (n: string) => RegExp, names: string[]) =>
    trace.symbols.filter((x) => x.day < 0 && names.some((n) => re(n).test(x.what)));
  const escRegex = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pat = (n: string) =>
    isTextOnlyKey(n)
      ? `custom [^:]*${escRegex(textFromKey(n)!)}`
      : n.includes("|")
        ? `custom [^:]*\\b${escRegex(n.slice(n.indexOf("|") + 1))}`
        : escRegex(n);

  const further = block((n) => new RegExp(`^${pat(n)}: \\d+ further entr`), multi);
  const times = block((n) => new RegExp(`^${pat(n)} times of day:`), timed);
  const head = trace.symbols.filter(
    (x) => x.day < 0 && x.cat === "times" && /^times of day and days with several entries/.test(x.what),
  );
  const label = (n: string) =>
    (isTextOnlyKey(n)
      ? textFromKey(n)!
      : n.includes("|")
        ? glossMap.get(n) ?? glossMap.get(n.slice(n.indexOf("|") + 1)) ?? n
        : categoryName(n)
    ).toLowerCase();

  return {
    multiLabels: multi.map(label),
    hasTimed: timed.length > 0,
    symbols: [...head, ...further, ...times],
  };
}

/** Per-day bit cost distributed across each day covered by day-level symbols. */
export function computeDayCosts(trace: Trace, days: number): number[] {
  const costs = new Array<number>(Math.max(0, days)).fill(0);
  if (days <= 0) return costs;
  for (const s of trace.symbols) {
    if (s.day < 0) continue;
    const len = Math.max(1, s.days ?? 1);
    const per = s.cost / 256 / len;
    const end = Math.min(days, s.day + len);
    for (let d = s.day; d < end; d++) costs[d]! += per;
  }
  return costs;
}

/** A sentence comparing early and late costs in the category with the most recorded facts. */
export function bestLearningSummary(trace: Trace): string {
  const candidates = [
    "bleeding",
    "symptoms",
    "pill",
    "mood",
    "energy",
    "mucus",
    "sex",
    "pain",
    "ovulationTest",
  ];
  let best: { cat: string; c: NonNullable<ReturnType<typeof learningCurve>> } | null = null;
  for (const cat of candidates) {
    const c = learningCurve(trace, cat);
    if (c && (!best || c.n > best.c.n)) best = { cat, c };
  }
  if (!best) return "";
  const { cat, c } = best;
  return `In ${categoryName(cat).toLowerCase()}, ${num.format(c.n)} recorded days: the first third cost ${fmtBits(c.firstThird)} bits a day on average, the last third ${fmtBits(c.lastThird)}.`;
}

export interface CategorySymbolGroup {
  key: string;
  subtotalCost: number;
  items: { symbol: TraceSymbol; runningCost: number }[];
}

/** Groups a category's symbols by cycle span with cumulative running totals across the category. */
export function groupCategorySymbols(
  trace: Trace,
  spans: readonly CycleSpan[],
  cat: string,
): CategorySymbolGroup[] {
  const syms = trace.symbols.filter((s) => s.cat === cat);
  const groups = new Map<string, TraceSymbol[]>();
  for (const s of syms) {
    const span = s.day < 0 ? null : spans.find((c) => s.day >= c.from && s.day <= c.to);
    const key = span ? `${span.label}, days ${span.from}–${span.to}` : "whole card";
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  let running = 0;
  const out: CategorySymbolGroup[] = [];
  for (const [key, list] of groups) {
    const subtotalCost = list.reduce((a, s) => a + s.cost, 0);
    const items = list.map((symbol) => {
      running += symbol.cost;
      return { symbol, runningCost: running };
    });
    out.push({ key, subtotalCost, items });
  }
  return out;
}

function unwrapBundleEnvelope(decodedEnvelopeJson: string): string {
  const parsed = JSON.parse(decodedEnvelopeJson) as { bundle?: unknown };
  return parsed.bundle ? JSON.stringify(parsed.bundle) : decodedEnvelopeJson;
}

/**
 * Computes the three prefix-truncation proof sentences for Section 3 ("Why the card ends with a check"):
 * 1. What the raw codec alone did when given its input without the last byte.
 * 2. What `parse()` did with the card cut by 1 byte.
 * 3. What `parse()` did with the card cut by `1 + CHECK_BYTES` bytes.
 */
export function computePrefixTruncationChecks(
  card: Uint8Array,
  codecTruncatedStatus: number,
  codecTruncatedText: string,
  bundleText: string,
  entries: number,
  bundleBytes: number,
  codecTruncatedStatusName?: string,
  inputLength?: number,
): string[] {
  const inLen = inputLength ?? Math.max(0, card.length - HASH_CODEC_REF_BYTES - CHECK_BYTES);
  const statusName =
    codecTruncatedStatusName ?? STATUS[codecTruncatedStatus] ?? `status ${codecTruncatedStatus}`;
  const items: string[] = [];
  const rBundle = codecTruncatedStatus === 0 ? unwrapBundleEnvelope(codecTruncatedText) : "";
  items.push(
    codecTruncatedStatus === 0
      ? `The codec alone, given this card's input without its last byte (${num.format(Math.max(0, inLen - 1))} bytes), decodes it without complaint ${
          rBundle === bundleText
            ? "to the same Bundle"
            : `to a different Bundle: ${num.format((JSON.parse(rBundle).entry as unknown[]).length)} entries and ${num.format(utf8.encode(rBundle).length)} bytes, against ${num.format(entries)} entries and ${num.format(bundleBytes)} bytes`
        }.`
      : `The codec alone, given this card's input without its last byte (${num.format(Math.max(0, inLen - 1))} bytes), refuses it (${statusName}); not every input is a prefix of another.`,
  );

  for (const cut of [1, 1 + CHECK_BYTES]) {
    let outcome: string;
    try {
      parse(card.slice(0, -cut));
      outcome = "accepted: the check matched by chance";
    } catch (e) {
      outcome = `refused before any codec runs: “${(e as Error).message}”`;
    }
    items.push(
      `The card without its last ${cut === 1 ? "byte" : `${cut} bytes (the check and one input byte)`}, ${num.format(Math.max(0, card.length - cut))} bytes: ${outcome}.`,
    );
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* Byte map & Sparkline pure layout helpers                            */
/* ------------------------------------------------------------------ */

export function computeStyleMap(map: ByteMap): Map<string, number> {
  const styleOf = new Map<string, number>();
  for (const r of map.runs) {
    if (!styleOf.has(r.cat)) styleOf.set(r.cat, styleOf.size % BYTE_MAP_STYLES);
  }
  return styleOf;
}

export function computeCategoryByteCounts(map: ByteMap): Map<string, number> {
  const counts = new Map<string, number>();
  for (const b of map.bytes) counts.set(b.cat, (counts.get(b.cat) ?? 0) + 1);
  return counts;
}

export function runDays(map: ByteMap, from: number, to: number): [number, number] | null {
  let a = Infinity;
  let b = -Infinity;
  for (let o = from; o <= to; o++) {
    const d = map.bytes[o]?.days;
    if (d) {
      a = Math.min(a, d[0]);
      b = Math.max(b, d[1]);
    }
  }
  return a <= b ? [a, b] : null;
}

export function bytesForDay(map: ByteMap, d: number): number[] {
  const out: number[] = [];
  for (const b of map.bytes) {
    if (b.days && d >= b.days[0] && d <= b.days[1]) out.push(b.offset);
  }
  return out;
}

export interface SparklineBar {
  x: number;
  y: number;
  width: number;
  height: number;
  peakDay: number;
  variant: "normal" | "dense" | "quiet";
}

export interface SparklineOnsetMark {
  index: number;
  x: number;
}

export interface SparklineLayout {
  width: number;
  height: number;
  padTop: number;
  padBottom: number;
  plotHeight: number;
  meanCost: number;
  maxCost: number;
  meanY: number;
  bars: SparklineBar[];
  onsetMarks: SparklineOnsetMark[];
}

export function computeSparklineLayout(
  dayCosts: readonly number[],
  days: number,
  spans: readonly CycleSpan[],
): SparklineLayout | null {
  if (days <= 1) return null;
  const width = 720;
  const height = 96;
  const padTop = 16;
  const padBottom = 18;
  const plotHeight = height - padTop - padBottom;
  const maxCost = Math.max(1, ...dayCosts);
  const bins = Math.min(days, 365);
  const barW = width / bins;
  const meanCost = dayCosts.reduce((a, b) => a + b, 0) / days;
  const meanY = padTop + plotHeight - (meanCost / maxCost) * plotHeight;

  const bars: SparklineBar[] = [];
  for (let b = 0; b < bins; b++) {
    const d0 = Math.floor((b * days) / bins);
    const d1 = Math.max(d0 + 1, Math.floor(((b + 1) * days) / bins));
    let peak = 0;
    let peakDay = d0;
    for (let d = d0; d < d1; d++) {
      const c = dayCosts[d] ?? 0;
      if (c >= peak) {
        peak = c;
        peakDay = d;
      }
    }
    const h = Math.max(1.5, (peak / maxCost) * plotHeight);
    const x = b * barW;
    const y = padTop + plotHeight - h;
    const w = Math.max(1, barW - (bins > 120 ? 0.35 : 1));
    const variant =
      peak >= meanCost * 1.5 ? "dense" : peak < 1 ? "quiet" : "normal";
    bars.push({ x, y, width: w, height: h, peakDay, variant });
  }

  const onsetMarks: SparklineOnsetMark[] = spans
    .filter((sp) => sp.index >= 1 && sp.from > 0 && sp.from < days)
    .map((sp) => ({ index: sp.index, x: (sp.from / days) * width }));

  return {
    width,
    height,
    padTop,
    padBottom,
    plotHeight,
    meanCost,
    maxCost,
    meanY,
    bars,
    onsetMarks,
  };
}

export interface NumericSeriesStat {
  cat: string;
  name: string;
  count: number;
  totalCost: number;
  avgBits: string;
}

export function numericSeriesStats(trace: Trace): NumericSeriesStat[] {
  const numeric = ["bbt", "skinTemp", "volume", "sleep"].filter(
    (c) => (trace.categories[c] ?? 0) > 2048,
  );
  return numeric.map((cat) => {
    const facts = trace.symbols.filter(
      (s) => s.cat === cat && s.day >= 0 && !s.days && !/not recorded/.test(s.what),
    );
    const totalCost = facts.reduce((a, s) => a + s.cost, 0);
    return {
      cat,
      name: categoryName(cat),
      count: facts.length,
      totalCost,
      avgBits: facts.length > 0 ? (totalCost / 256 / facts.length).toFixed(1) : "0.0",
    };
  });
}

export function cycleComparisonSentence(rows: readonly CycleRow[]): string {
  const len = (c: CycleSpan) => c.to - c.from + 1;
  const complete = rows.filter((r) => r.span.complete && r.span.index >= 1);
  if (complete.length < 4) return "";
  const perDay = (r: CycleRow) => r.cost / 256 / len(r.span);
  const later = complete.slice(2).map(perDay).sort((a, b) => a - b);
  return `The first complete cycle cost ${perDay(complete[0]!).toFixed(1)} bits a day; from the third complete cycle on, the median is ${later[later.length >> 1]!.toFixed(1)} bits a day.`;
}

export function ownVocabDeclarationText(card: Pick<ExplainCard, "trace" | "card">): string {
  const d = card.trace.symbols.filter((s) => s.cat === "declarations");
  const cost = d.reduce((a, s) => a + s.cost, 0);
  return `The own-vocabulary ${TERMS.sample} declares ${num.format(d.length)} concepts and code systems for ${fmtBytes(cost)} bytes, ${Math.round((100 * cost) / 2048 / card.card.length)}% of its ${num.format(card.card.length)}-byte card.`;
}

export function quickExampleFromCard(card: Pick<ExplainCard, "model" | "card">): QuickExampleData {
  const bleedDays = new Set((card.model.bleeding ?? []).map((e) => datePart(e.date))).size;
  return {
    persona: "calendar-only",
    bleedDays,
    cardBytes: card.card.length,
  };
}
