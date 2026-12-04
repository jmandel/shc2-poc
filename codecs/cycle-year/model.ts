/**
 * model.ts — the domain model for a "cycle-year" card: what one dense QR code
 * can say about up to 400 days of consumer cycle tracking.
 *
 * This file (with vocab.ts) is the single source of truth for the card's
 * information content. toBundle (to-bundle.ts) is a pure function of the
 * normalized model and fromBundle inverts it exactly.
 *
 * Design rule: built-in series, tables and scales are SHORTCUTS that make
 * expected content cheap; they are never the limit of what can be said.
 *   - Every coded value accepts any concept key (vocab.ts) as an escape.
 *   - Anything without a built-in slot goes into a custom series with one of
 *     three shapes (boolean, coded set, quantity), or a custom interval or
 *     procedure.
 *   - Concepts outside the built-in vocabularies may carry a display label.
 * What remains unrepresentable is listed in EXPRESSIVENESS.md.
 *
 * Conventions
 * - Days are integer offsets 0..days-1 from `start` (a calendar date, no time).
 * - Every per-day series has `days` entries. `null` (or `[]`) means NOT
 *   RECORDED. Absence never means "no": explicit negatives are values.
 */
import {
  BLEEDING, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CODED_SERIES, ENERGY, FLOW_VALUE, INTERVAL_CODE, INTERVAL_KIND, LEVELS, LEVEL_NAMES, LIMITS,
  MED_STATUS, MEDICATION_INDEX, MOOD, MUCUS, OVULATION_TEST, PILL_LOG, PROCEDURE, PROCEDURE_CODE, R4_VITAL_SIGN_CODES,
  RESERVED_SERIES_CODES, SEX, SYMPTOM_INDEX, TEST_RESULT, compareAnyConcept, compareMedication, compareSymptom, conceptProblem,
  labelProblem, OBS, conceptKey, parseConcept, WELL_KNOWN_SYSTEMS, VITAL_SIGNS, type CodedSeries, type ConceptKey,
  BUILTIN_CONDITIONS, CONDITION_STATUS, COVERAGE_STATUS, COVERAGE_SERIES, SKIN_TEMP_KIND, QUESTIONS, QUESTION_NAMES, CONDITION_INDEX,
  compareCondition, coverageSeriesKey, isCodedQuestion, answerNames, answerKey, COVERAGE_VALUE, SYS, VITAL_SIGN_PROFILES, UCUM_VITALS_COMMON,
  EXCLUDE_REASON, EXCLUDED_COMP, EXCLUDE_REASON_COMP, EXCLUDE_REASON_KEY, EXCLUDE_REASON_BY_KEY,
} from "./vocab.ts";

export * from "./vocab.ts";

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

/** 13 calendar months starting on any day span at most 397 days; 400 leaves a small margin. */
export const MAX_DAYS = 400;
export const MIN_START = "2000-01-01";
export const MAX_START = "2099-12-31";
/** Bounds the work of any encoder or decoder. Far above real use: the heaviest sample has under 3,000 facts. */
export const MAX_FACTS = 20000;
export const SLEEP_MAX_MIN = 1440;
/** BBT bounds in hundredths: a generous physiological range for a waking reading. */
export const BBT_RANGE: Record<Bbt["unit"], [number, number]> = { Cel: [3400, 4200], "[degF]": [9300, 10760] };
/** Wearable nightly temperature bounds in hundredths, by kind and unit. */
export const SKIN_TEMP_RANGE: Record<SkinTempKind, Record<SkinTemp["unit"], [number, number]>> = {
  deviation: { Cel: [-500, 500], "[degF]": [-900, 900] },
  absolute: { Cel: [2500, 4000], "[degF]": [7700, 10400] },
};
/** Collected menstrual fluid per day, whole mL. */
export const VOLUME_MAX_ML = 500;
export const SOURCE_NAME_MAX = 64;
export const SOURCE_VERSION_MAX = 32;

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

// The model's types are defined once, in model.d.ts (the normative, published definition).
import type {
  Answer, Bbt, BuiltinInterval, BuiltinProcedure, CodedInterval, CodedProcedure, ConditionEntry, Coverage, CustomBooleanSeries, CustomCodedSeries,
  CustomQuantitySeries, CustomSeries, CycleYear, ExcludeReason, Interval, IntervalKind, MedDose, MedEntry, PatientInfo, Procedure, ProcedureKind, Question, SkinTemp, SkinTempKind, Source,
  CustomComponentsSeries, CustomComponent, ComponentValue, Entry, TempDay, TempEntry,
} from "./model.d.ts";
export type {
  Answer, Bbt, Bleeding, BuiltinCondition, BuiltinInterval, BuiltinMedication, BuiltinProcedure, BuiltinSymptom, Coded, CodedInterval, CodedProcedure,
  ConceptKey, ConditionEntry, ConditionStatus, Coverage, CoverageSeries, CoverageStatus, CustomBooleanSeries, CustomCodedSeries, CustomQuantitySeries,
  CustomSeries, CycleYear, DayIndex, Energy, ExcludeReason, HistoryDate, Interval, IntervalKind, MedDose, MedEntry, MedStatus, Mood, Mucus, OvulationTest, PatientInfo,
  PeriodsStopped, PillLog, Procedure, ProcedureKind, Question, Sex, SkinTemp, SkinTempKind, Source, TemperatureUnit, TestResult, UsualCycleLength, YesNo,
  CustomComponentsSeries, CustomComponent, CustomBooleanComponent, CustomCodedComponent, CustomQuantityComponent, ComponentValue, Day, DaySet, Entry, TempDay, TempEntry,
} from "./model.d.ts";

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A proleptic-Gregorian calendar date YYYY-MM-DD (any year 0000–9999; pure arithmetic, no Date). */
export function isDate(s: string): boolean {
  const m = typeof s === "string" ? DATE_RE.exec(s) : null;
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
}
/** A FHIR date of any precision: YYYY, YYYY-MM or YYYY-MM-DD. */
export function isPartialDate(s: unknown): s is string {
  return typeof s === "string" && (/^\d{4}$/.test(s) || (/^\d{4}-\d{2}$/.test(s) && isDate(s + "-01")) || isDate(s));
}
/** The last calendar day a partial date covers. */
export function lastDayOf(s: string): string {
  if (s.length === 10) return s;
  if (s.length === 4) return `${s}-12-31`;
  const [y, m] = s.split("-").map(Number);
  return addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
}
/** The first calendar day a partial date covers. */
export const firstDayOf = (s: string) => (s.length === 10 ? s : s.length === 7 ? `${s}-01` : `${s}-01-01`);
export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/* ------------------------------------------------------------------ */
/* Built-in concept bookkeeping                                        */
/* ------------------------------------------------------------------ */

/** Concepts that are part of a built-in vocabulary; they never carry a label. */
export const BUILTIN_CONCEPTS: Set<ConceptKey> = new Set([
  ...BUILTIN_SYMPTOMS.map((e) => e.id), ...BUILTIN_MEDICATIONS.map((e) => e.id),
  ...Object.values(LEVELS).flat(), ...Object.values(FLOW_VALUE),
  ...Object.values(INTERVAL_CODE).flatMap((x) => [x.code, x.value]),
  ...Object.values(PROCEDURE_CODE),
  ...BUILTIN_CONDITIONS.map((e) => e.id),
  ...Object.values(COVERAGE_VALUE),
  ...QUESTION_NAMES.flatMap((q) => answerNames(q).map((a) => answerKey(q, a)!)),
  conceptKey(SYS.proposed, "all-series"), conceptKey(SYS.proposed, "medication-log"), conceptKey(SYS.proposed, "logged-series"),
  conceptKey(EXCLUDED_COMP.system, EXCLUDED_COMP.code), conceptKey(EXCLUDE_REASON_COMP.system, EXCLUDE_REASON_COMP.code),
  ...Object.values(EXCLUDE_REASON_KEY),
  ...RESERVED_SERIES_CODES,
  conceptKey(VITAL_SIGNS.system, VITAL_SIGNS.code),
]);

const levelOf = (series: CodedSeries, v: string): string => {
  const i = (LEVELS[series] as readonly string[]).indexOf(v);
  return i >= 0 ? LEVEL_NAMES[series][i] : v;
};
const isLevelName = (series: CodedSeries, v: string) => (LEVEL_NAMES[series] as readonly string[]).includes(v);
const intervalKindOf = (code: string, value: string) => INTERVAL_KIND.find((k) => INTERVAL_CODE[k].code === code && INTERVAL_CODE[k].value === value);
const procedureKindOf = (code: string) => PROCEDURE.find((k) => PROCEDURE_CODE[k] === code);
/**
 * A coverage series name for a concept key that names a built-in series (normalizes long spellings).
 * The two skin-temperature codes name the series "skinTemp" only when they are the code toBundle
 * writes for it on this card (`absolute`: the card has absolute readings); the other code stays a
 * concept, a statement about a series the card has no readings of. So the mapping is lossless.
 */
const coverageSeriesOf = (series: string, absolute: boolean): string => {
  if ((COVERAGE_SERIES as readonly string[]).includes(series)) return series;
  const k = canonKey(series);
  if (k === conceptKey(OBS.skinTempAbsolute.system, OBS.skinTempAbsolute.code)) return absolute ? "skinTemp" : k;
  if (k === conceptKey(OBS.skinTempDeviation.system, OBS.skinTempDeviation.code)) return absolute ? k : "skinTemp";
  return COVERAGE_SERIES.find((s) => coverageSeriesKey(s) === k) ?? k;
};
/** Whether the card's skin temperature is absolute with at least one reading (what toBundle names). */
const absoluteSkinTemp = (t: unknown): boolean =>
  isObj(t) && t.kind === "absolute" && Array.isArray(t.values) && t.values.some((v: unknown) => v != null);
/** Answer name for an escape value equal to a built-in answer. */
const answerOf = (q: Question, v: string | number): string | number =>
  typeof v !== "string" || !isCodedQuestion(q) ? v : answerNames(q).find((a) => answerKey(q, a) === canonKey(v)) ?? canonKey(v);
/** SNOMED CT written as "http://snomed.info/sct|<id>" becomes the bare id. */
const canonKey = (key: string) => (typeof key === "string" && key.startsWith("http://snomed.info/sct|") ? conceptKey("http://snomed.info/sct", key.slice(23)) : key);

/** All label-eligible concepts the model mentions (escape values, custom codes and values). */
export function mentionedEscapes(m: CycleYear): Set<ConceptKey> {
  const out = new Set<ConceptKey>();
  const add = (k: ConceptKey) => { if (!BUILTIN_CONCEPTS.has(k)) out.add(k); };
  const vals = (slots: unknown[] | null | undefined, set: boolean) => (slots ?? []).flatMap((x) => dayEntries(x, set).map((e) => e.value));
  vals(m.symptoms, true).forEach(add);
  vals(m.medications, true).forEach((e) => add(e.code));
  for (const s of [m.bbt?.values, m.skinTemp?.values]) {
    for (const slot of s ?? []) {
      for (const e of tempDayEntries(slot)) {
        if (e.excluded && e.excludeReason && !(EXCLUDE_REASON as readonly string[]).includes(e.excludeReason)) add(canonKey(e.excludeReason));
      }
    }
  }
  for (const s of CODED_SERIES) for (const v of vals(m[s], false)) if (v != null && !isLevelName(s, v)) add(v);
  for (const iv of m.intervals) if ("code" in iv) { add(iv.code); add(iv.value); }
  for (const p of m.procedures) if ("code" in p) add(p.code);
  for (const c of m.conditions) add(c.code);
  for (const c of m.coverage) if (!(COVERAGE_SERIES as readonly string[]).includes(c.series)) add(c.series);
  for (const a of m.answers) if (typeof a.value === "string" && !answerNames(a.question).includes(a.value)) add(a.value);
  for (const c of m.custom) {
    add(c.code);
    if (c.shape === "coded") vals(c.values, true).forEach(add);
    if (c.shape === "components") {
      const readings = vals(c.values, false) as ComponentValue[][];
      c.components.forEach((k, j) => { add(k.code); if (k.shape === "coded") for (const r of readings) if (r?.[j] != null) add(r[j] as string); });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Entries: several values a day, times of day                          */
/* ------------------------------------------------------------------ */

/** One entry of a day as the code handles it: the value and the time (null: none). */
export interface DayEntry<T = any> { value: T; time: string | null }
const hasValueField = (x: unknown) => isObj(x) && "value" in x;
/** Whether a day is written in the entries form: an array of {value, time?} objects. */
export const isEntryDay = (slot: unknown): boolean => Array.isArray(slot) && slot.length > 0 && slot.some(hasValueField);
/** The entries of one day, in either spelling, values as written (null slot: none). */
export function dayEntries(slot: unknown, set: boolean): DayEntry[] {
  if (slot == null) return [];
  if (isEntryDay(slot)) return (slot as any[]).map((e) => ({ value: e?.value, time: e?.time ?? null }));
  if (set) return Array.isArray(slot) ? slot.map((v) => ({ value: v, time: null })) : [];
  return [{ value: slot, time: null }];
}
/** Canonical TempEntry list for one day of bbt or skinTemp (preserving excluded + excludeReason). */
export interface NormTempEntry { value: number; time: string | null; excluded: boolean; excludeReason: string | null }
export function tempDayEntries(slot: unknown): NormTempEntry[] {
  if (slot == null) return [];
  if (isEntryDay(slot)) {
    return (slot as any[]).map((e) => ({
      value: e?.value,
      time: e?.time ?? null,
      excluded: e?.excluded === true,
      excludeReason: e?.excluded === true && e?.excludeReason != null ? String(e.excludeReason) : null,
    }));
  }
  return [{ value: slot as number, time: null, excluded: false, excludeReason: null }];
}
export function tempDaySlot(es: NormTempEntry[]): TempDay {
  if (!es.length) return null;
  if (es.length === 1 && es[0].time == null && !es[0].excluded) return es[0].value;
  return es.map((e) => {
    const o: TempEntry = { value: e.value };
    if (e.time != null) o.time = e.time;
    if (e.excluded) {
      o.excluded = true;
      if (e.excludeReason != null) o.excludeReason = e.excludeReason;
    }
    return o;
  });
}
function canonExcludeReason(r: string): string {
  if ((EXCLUDE_REASON as readonly string[]).includes(r)) return r;
  const k = canonKey(r);
  return EXCLUDE_REASON_BY_KEY.get(k) ?? k;
}
function reduceMedDose(d: MedDose): MedDose {
  let { value, scale, unit } = d;
  while (scale > 0 && value % 10 === 0) { value /= 10; scale--; }
  return { value, scale, unit };
}
function cmpDose(a: MedDose | null | undefined, b: MedDose | null | undefined): number {
  if ((a == null) !== (b == null)) return a == null ? -1 : 1;
  if (!a || !b) return 0;
  if (a.unit !== b.unit) return a.unit < b.unit ? -1 : 1;
  const da = BigInt(a.value) * 10n ** BigInt(6 - a.scale);
  const db = BigInt(b.value) * 10n ** BigInt(6 - b.scale);
  if (da !== db) return da < db ? -1 : 1;
  return a.scale - b.scale;
}
/** Seconds since midnight of a valid time of day. */
export const timeSecs = (t: string) => +t.slice(0, 2) * 3600 + +t.slice(3, 5) * 60 + (t.length === 14 ? +t.slice(6, 8) : 0);
/** The UTC offset of a valid time of day, in seconds. */
export const offsetSecs = (t: string) => { const o = t.slice(-6); return (o[0] === "-" ? -1 : 1) * (+o.slice(1, 3) * 3600 + +o.slice(4, 6) * 60); };
/**
 * Canonical order of one day's entries of a series: entries without a time first (by
 * value), then by instant (local time minus offset), then by local time, then by value.
 */
export function compareEntries<T>(cmp: (a: T, b: T) => number) {
  return (a: DayEntry<T>, b: DayEntry<T>): number => {
    if ((a.time == null) !== (b.time == null)) return a.time == null ? -1 : 1;
    if (a.time != null && b.time != null) {
      const d = timeSecs(a.time) - offsetSecs(a.time) - (timeSecs(b.time) - offsetSecs(b.time)) || timeSecs(a.time) - timeSecs(b.time);
      if (d) return d;
    }
    return cmp(a.value, b.value);
  };
}
/**
 * One day in canonical spelling, from its canonical entries in canonical order: the
 * plain form (the value; for a set series the items) when no entry has a time and a
 * single-valued series has one entry; otherwise the entries.
 */
export function daySlot(es: DayEntry[], set: boolean): any {
  if (!es.length) return set ? [] : null;
  // plain: no time, and one entry (a set: no item listed twice); a repeat is written as entries
  const repeats = set && new Set(es.map((e) => JSON.stringify(e.value))).size < es.length;
  if (es.every((e) => e.time == null) && (set ? !repeats : es.length === 1)) return set ? es.map((e) => e.value) : es[0].value;
  return es.map((e) => (e.time == null ? { value: e.value } : { value: e.value, time: e.time }));
}
/** Built-in per-day series in canonical order (the codec's order for entries and times). */
export const PER_DAY_SERIES = ["bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest",
  "sex", "mood", "energy", "sleep", "pill", "medications"] as const;
/** Every per-day series of a model: name (a custom series: its code), whether it is a set series, and its days. */
export function perDaySeries(m: CycleYear): { name: string; set: boolean; slots: unknown[] }[] {
  const out: { name: string; set: boolean; slots: unknown[] }[] = [];
  for (const k of PER_DAY_SERIES) {
    const raw = k === "bbt" || k === "skinTemp" ? (m as any)[k]?.values : (m as any)[k];
    out.push({ name: k, set: k === "symptoms" || k === "medications", slots: Array.isArray(raw) ? raw : [] });
  }
  for (const c of m.custom ?? []) out.push({ name: c.code, set: c.shape === "coded", slots: Array.isArray(c.values) ? c.values : [] });
  return out;
}
/** Lexicographic order of component readings: per component, not recorded first, then false < true, numbers, concepts. */
export const compareReading = (a: ComponentValue[], b: ComponentValue[]): number => {
  for (let j = 0; j < Math.max(a.length, b.length); j++) {
    const x = a[j] ?? null, y = b[j] ?? null;
    if (x === y) continue;
    if (x == null) return -1;
    if (y == null) return 1;
    const c = typeof x === "boolean" ? Number(x) - Number(y) : typeof x === "number" ? x - (y as number) : compareAnyConcept(x as string, y as string);
    if (c) return c;
  }
  return 0;
};
const MED_STATUS_ORDER = (s: string) => MED_STATUS.indexOf(s as any);
const codedCmp = (s: CodedSeries) => (a: string, b: string) => {
  const ia = (LEVEL_NAMES[s] as readonly string[]).indexOf(a), ib = (LEVEL_NAMES[s] as readonly string[]).indexOf(b);
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(a, b);
};

/** The order of two answers to one question (by time, then value): the time as entries order it;
 * a coded answer by its place in the answer list, then concepts; a number by value. */
function compareAnswer(a: Answer, b: Answer): number {
  const t = compareEntries<null>(() => 0)({ value: null, time: a.time ?? null }, { value: null, time: b.time ?? null });
  if (t) return t;
  if (typeof a.value === "number" && typeof b.value === "number") return a.value - b.value;
  const names = answerNames(a.question) as readonly string[];
  const ia = names.indexOf(a.value as string), ib = names.indexOf(b.value as string);
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(String(a.value), String(b.value));
}

/* ------------------------------------------------------------------ */
/* Construction and normalization/* ------------------------------------------------------------------ */
/* Construction and normalization                                      */
/* ------------------------------------------------------------------ */

export function emptyModel(start: string, days: number): CycleYear {
  const nul = () => Array.from({ length: days }, () => null);
  const sets = () => Array.from({ length: days }, () => []);
  return {
    patient: null, source: null, reduced: false, start, days, conditions: [], coverage: [],
    bleeding: nul(), volume: nul(), pain: nul(), symptoms: sets(), bbt: null, skinTemp: null,
    mucus: nul(), ovulationTest: nul(), progesteroneTest: nul(), pregnancyTest: nul(), sex: nul(), mood: nul(), energy: nul(),
    sleep: nul(), pill: nul(), medications: sets(), intervals: [], procedures: [], answers: [], custom: [], labels: {},
  };
}

/**
 * A components series in canonical form: codes and coded values canonical, each
 * quantity component at its smallest exact scale, components never recorded dropped,
 * the rest in canonical concept order, readings with no value null; null when empty.
 */
function normalizeComponents(code: ConceptKey, c: CustomComponentsSeries, n: number): CustomSeries | null {
  const days = Array.from({ length: n }, (_, d) => dayEntries(c.values?.[d], false)
    .map((e) => ({ value: (e.value as ComponentValue[]).map((v, j) => (v == null ? null : c.components[j]?.shape === "coded" ? canonKey(v as string) : v === 0 ? 0 : v)), time: e.time == null ? null : canonTime(e.time) })));
  const all = days.flat();
  const cols = c.components.map((k, j) => {
    if (k.shape !== "quantity") return { def: { code: canonKey(k.code), shape: k.shape } as CustomComponent, j, div: 1 };
    let scale = k.scale, div = 1;
    while (scale > 0 && all.every((e) => e.value[j] == null || (e.value[j] as number) % (div * 10) === 0)) { div *= 10; scale--; }
    return { def: { code: canonKey(k.code), shape: "quantity", unit: k.unit, scale } as CustomComponent, j, div };
  }).filter((x) => all.some((e) => e.value[x.j] != null)).sort((a, b) => compareAnyConcept(a.def.code, b.def.code));
  if (!cols.length) return null;
  const cmp = compareEntries(compareReading);
  const values = days.map((es) => daySlot(es.map((e) => ({ value: cols.map((x) => (e.value[x.j] == null ? null : x.def.shape === "quantity" ? (e.value[x.j] as number) / x.div : e.value[x.j])), time: e.time }))
    .filter((e) => e.value.some((v) => v != null)).sort(cmp), false));
  return { code, shape: "components", components: cols.map((x) => x.def), values };
}

/**
 * Canonical form. Assumes validate() reports no errors. Fills series to `days`;
 * writes escape values that equal a built-in level as the level name, built-in
 * interval/procedure concepts as their kind, SNOMED CT keys bare; sorts sets
 * (built-in table order, then SNOMED ids numerically, then code-point order),
 * intervals (start, kind, code, value, end), procedures (day, kind, code),
 * custom series (by code); drops empty custom series and unused labels; reduces
 * each quantity series to its smallest exact scale; bbt is null when empty.
 */
export function normalize(m: CycleYear): CycleYear {
  const n = m.days;
  const noNegZero = (v: any) => (v === 0 ? 0 : v); // -0 → 0
  /** The days of a series: entries canonical and in canonical order. */
  const days = <T>(a: unknown, set: boolean, cmp: (x: T, y: T) => number, f: (v: T) => T = (v) => v): DayEntry<T>[][] =>
    Array.from({ length: n }, (_, i) => dayEntries(Array.isArray(a) ? a[i] : null, set)
      .map((e) => ({ value: noNegZero(f(e.value)), time: e.time == null ? null : canonTime(e.time) })).sort(compareEntries(cmp)));
  const slots = (es: DayEntry[][], set: boolean) => es.map((x) => daySlot(x, set));
  const num = (x: number, y: number) => x - y;
  const series = (a: unknown, cmp: (x: any, y: any) => number = num, f?: (v: any) => any) => slots(days(a, false, cmp, f), false);
  const sets = (a: unknown, cmp: (x: any, y: any) => number, f?: (v: any) => any) => slots(days(a, true, cmp, f), true);
  const idx = (t: readonly string[]) => (x: string, y: string) => t.indexOf(x) - t.indexOf(y);
  const out = emptyModel(m.start, n);
  const p = m.patient;
  if (p && (p.family || p.given?.length || p.birthDate)) {
    out.patient = {
      ...(p.family ? { family: p.family } : {}),
      ...(p.given?.length ? { given: [...p.given] } : {}),
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
    };
  }
  out.reduced = m.reduced === true;
  if (m.source) out.source = { name: m.source.name, ...(m.source.version != null ? { version: m.source.version } : {}) };
  out.conditions = (m.conditions ?? []).map((c): ConditionEntry => ({ code: canonKey(c.code), ...(c.status != null ? { status: c.status } : {}), ...(c.onset != null ? { onset: c.onset } : {}) }))
    // the same condition stated twice: by status (unstated first), then onset (unstated first, then as text)
    .sort((a, b) => compareCondition(a.code, b.code) || (a.status == null ? -1 : CONDITION_STATUS.indexOf(a.status) + 0) - (b.status == null ? -1 : CONDITION_STATUS.indexOf(b.status))
      || (a.onset == null ? (b.onset == null ? 0 : -1) : b.onset == null ? 1 : a.onset < b.onset ? -1 : a.onset > b.onset ? 1 : 0));
  const seriesIdx = (s: string) => { const i = (COVERAGE_SERIES as readonly string[]).indexOf(s); return i < 0 ? COVERAGE_SERIES.length : i; };
  out.coverage = (m.coverage ?? []).map((c): Coverage => ({ series: coverageSeriesOf(c.series, absoluteSkinTemp(m.skinTemp)), start: c.start, end: c.end, status: c.status }))
    .sort((a, b) => seriesIdx(a.series) - seriesIdx(b.series) || (seriesIdx(a.series) === COVERAGE_SERIES.length ? compareAnyConcept(a.series, b.series) : 0) || a.start - b.start);
  out.bleeding = series(m.bleeding, idx(BLEEDING));
  out.volume = series(m.volume);
  out.pain = series(m.pain);
  out.symptoms = sets(m.symptoms, compareSymptom, canonKey);
  const normTemp = (vals: unknown): TempDay[] => {
    const cmpT = (a: NormTempEntry, b: NormTempEntry): number => {
      if ((a.time == null) !== (b.time == null)) return a.time == null ? -1 : 1;
      if (a.time != null && b.time != null) {
        const dt = timeSecs(a.time) - offsetSecs(a.time) - (timeSecs(b.time) - offsetSecs(b.time)) || timeSecs(a.time) - timeSecs(b.time);
        if (dt) return dt;
      }
      if (a.value !== b.value) return a.value - b.value;
      if (a.excluded !== b.excluded) return a.excluded ? 1 : -1;
      if ((a.excludeReason == null) !== (b.excludeReason == null)) return a.excludeReason == null ? -1 : 1;
      if (a.excludeReason && b.excludeReason) {
        const ia = (EXCLUDE_REASON as readonly string[]).indexOf(a.excludeReason);
        const ib = (EXCLUDE_REASON as readonly string[]).indexOf(b.excludeReason);
        if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
        return compareAnyConcept(a.excludeReason, b.excludeReason);
      }
      return 0;
    };
    return Array.from({ length: n }, (_, i) => {
      const es = tempDayEntries(Array.isArray(vals) ? vals[i] : null)
        .map((e): NormTempEntry => ({
          value: noNegZero(e.value),
          time: e.time == null ? null : canonTime(e.time),
          excluded: e.excluded === true,
          excludeReason: e.excluded === true && e.excludeReason != null ? canonExcludeReason(e.excludeReason) : null,
        }))
        .sort(cmpT);
      return tempDaySlot(es);
    });
  };
  if (m.bbt && m.bbt.values?.some((v) => v != null)) out.bbt = { unit: m.bbt.unit, values: normTemp(m.bbt.values) };
  if (m.skinTemp && m.skinTemp.values?.some((v) => v != null)) out.skinTemp = { kind: m.skinTemp.kind, unit: m.skinTemp.unit, values: normTemp(m.skinTemp.values) };
  for (const s of CODED_SERIES) (out as any)[s] = series((m as any)[s], codedCmp(s), (v: string) => levelOf(s, canonKey(v)));
  out.sleep = series(m.sleep);
  out.pill = series(m.pill, idx(PILL_LOG));
  out.medications = sets(
    m.medications,
    (a: MedEntry, b: MedEntry) => compareMedication(a.code, b.code) || MED_STATUS_ORDER(a.status) - MED_STATUS_ORDER(b.status) || cmpDose(a.dose, b.dose),
    (e: MedEntry) => ({ code: canonKey(e.code), status: e.status, ...(e.dose != null ? { dose: reduceMedDose(e.dose) } : {}) }),
  );

  const kIdx = (x: Interval) => ("kind" in x ? INTERVAL_KIND.indexOf(x.kind) : INTERVAL_KIND.length);
  out.intervals = (m.intervals ?? []).map((x): Interval => {
    if ("kind" in x) return { kind: x.kind, start: x.start, end: x.end };
    const code = canonKey(x.code), value = canonKey(x.value), kind = intervalKindOf(code, value);
    return kind ? { kind, start: x.start, end: x.end } : { code, value, start: x.start, end: x.end };
  }).sort((a, b) => a.start - b.start || kIdx(a) - kIdx(b)
    || ("code" in a && "code" in b ? compareAnyConcept(a.code, b.code) || compareAnyConcept(a.value, b.value) : 0) || a.end - b.end);
  // intervals of one state that overlap or touch are one interval (the same days in that state)
  const ivSame = (a: Interval, b: Interval) => ("kind" in a ? "kind" in b && a.kind === b.kind : "code" in b && a.code === b.code && a.value === b.value);
  out.intervals = out.intervals.reduce((acc: Interval[], x) => {
    const prev = acc.find((y) => ivSame(y, x) && x.start <= y.end + 1);
    if (prev) prev.end = Math.max(prev.end, x.end); else acc.push({ ...x });
    return acc;
  }, []);
  const pIdx = (x: Procedure) => ("kind" in x ? PROCEDURE.indexOf(x.kind) : PROCEDURE.length);
  out.procedures = (m.procedures ?? []).map((x): Procedure => {
    const t = x.time != null ? { time: canonTime(x.time) } : {};
    if ("kind" in x) return { kind: x.kind, date: x.date, ...t };
    const code = canonKey(x.code), kind = procedureKindOf(code);
    return kind ? { kind, date: x.date, ...t } : { code, date: x.date, ...t };
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || pIdx(a) - pIdx(b) || ("code" in a && "code" in b ? compareAnyConcept(a.code, b.code) : 0)
    || compareEntries<null>(() => 0)({ value: null, time: a.time ?? null }, { value: null, time: b.time ?? null }));
  out.answers = (m.answers ?? []).map((a): Answer => ({ question: a.question, day: a.day, value: noNegZero(answerOf(a.question, a.value)), ...(a.time != null ? { time: canonTime(a.time) } : {}) }))
    .sort((a, b) => a.day - b.day || QUESTION_NAMES.indexOf(a.question) - QUESTION_NAMES.indexOf(b.question)
      || compareAnswer(a, b));

  out.custom = (m.custom ?? []).map((c): CustomSeries | null => {
    const code = canonKey(c.code);
    if (c.shape === "boolean") { const v = series(c.values, (x: boolean, y: boolean) => Number(x) - Number(y)); return v.some((x) => x != null) ? { code, shape: "boolean", values: v } : null; }
    if (c.shape === "coded") { const v = sets(c.values, compareAnyConcept, canonKey); return v.some((x) => x.length) ? { code, shape: "coded", values: v } : null; }
    if (c.shape === "components") return normalizeComponents(code, c, n);
    const es = days<number>(c.values, false, num);
    let scale = c.scale, div = 1;
    if (!es.some((x) => x.length)) return null;
    while (scale > 0 && es.flat().every((e) => e.value % (div * 10) === 0)) { div *= 10; scale--; }
    return { code, shape: "quantity", unit: c.unit, scale, values: slots(es.map((x) => x.map((e) => ({ value: noNegZero(e.value / div), time: e.time }))), false) };
  }).filter((c): c is CustomSeries => c != null).sort((a, b) => compareAnyConcept(a.code, b.code));

  const used = mentionedEscapes(out);
  const labels: Record<string, string> = {};
  for (const key of Object.keys(m.labels ?? {}).map(canonKey).filter((x) => used.has(x)).sort(compareAnyConcept)) {
    labels[key] = (m.labels as any)[key] ?? (m.labels as any)[`http://snomed.info/sct|${key}`];
  }
  out.labels = labels;
  return out;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export interface Problem { level: "error" | "warning"; path: string; message: string; day?: number; date?: string }

/** Integers as the model allows them: safe integers (|v| < 2^53). -0 is reported separately. */
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?[+-](0\d|1[0-4]):(00|15|30|45)$/;
/** Why `v` is not a `TimeOfDay`, or null. */
export function timeProblem(v: unknown): string | null {
  return typeof v === "string" && TIME_OF_DAY_RE.test(v) && !v.endsWith("-00:00") ? null
    : `${JSON.stringify(v)} is not a time of day HH:MM or HH:MM:SS with a UTC offset ±HH:MM (hours ≤ 14, minutes 00/15/30/45, not -00:00)`;
}
/** Canonical spelling of a valid time: seconds only when not 00. */
export const canonTime = (v: string) => (v.length === 14 && v.slice(5, 8) === ":00" ? v.slice(0, 5) + v.slice(8) : v);
const UNIT_RE = /^[\x21-\x7e]+$/;

/**
 * Every problem that makes the model unrepresentable (errors) or non-conformant
 * (warnings), with the field path, and for per-day data the day and date.
 */
export function validate(m: CycleYear): Problem[] {
  try {
    return validateUnsafe(m);
  } catch (e) {
    // Safety net only: validate is written to return problems for every input, and a fuzz test checks that this never fires.
    return [{ level: "error", path: "", message: `internal: validate failed on this input (${String(e)})` }];
  }
}

/** Fields each object may carry. Anything else is reported, never dropped silently. */
export const MODEL_FIELDS = ["patient", "source", "reduced", "start", "days", "conditions", "coverage", "bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp",
  "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex", "mood", "energy", "sleep", "pill", "medications", "intervals", "procedures",
  "answers", "custom", "labels"] as const;
const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);

function validateUnsafe(m: CycleYear): Problem[] {
  const out: Problem[] = [];
  let startOk = true;
  const dateOf = (d: number) => (startOk ? addDays(m.start, d) : undefined);
  const err = (path: string, message: string, day?: number) =>
    out.push({ level: "error", path, message: day == null ? message : `${message} (day ${day}, ${dateOf(day) ?? "?"})`, ...(day == null ? {} : { day, date: dateOf(day) }) });
  const warn = (path: string, message: string) => out.push({ level: "warning", path, message });
  const fields = (o: Record<string, unknown>, path: string, allowed: readonly string[]) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) err(path ? `${path}.${k}` : k, `unknown field "${k}" (allowed: ${allowed.join(", ")})`);
  };

  if (!isObj(m)) return [{ level: "error", path: "", message: "the model must be a JSON object" }];
  fields(m, "", MODEL_FIELDS);
  // numbers: JSON-parsed values cannot show their spelling, but -0, NaN and ±Infinity are visible and never allowed
  const walk = (v: unknown, path: string, depth: number): void => {
    if (depth > 9) return;
    if (typeof v === "number") { if (Object.is(v, -0)) err(path, "-0 is not allowed; write 0"); else if (!Number.isFinite(v)) err(path, `${v} is not a number JSON can carry`); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, depth + 1);
  };
  walk(m, "", 0);

  if (typeof m?.start !== "string" || !isDate(m.start)) { err("start", `"${m?.start}" is not a calendar date YYYY-MM-DD`); startOk = false; }
  else if (m.start < MIN_START || m.start > MAX_START) { err("start", `${m.start} is outside ${MIN_START}..${MAX_START}`); startOk = false; }
  if (!isInt(m?.days) || m.days < 1 || m.days > MAX_DAYS) { err("days", `${m?.days} is not an integer in 1..${MAX_DAYS}`); return out; }
  const n = m.days;

  if (m.patient != null) {
    const p = m.patient as any;
    if (typeof p !== "object" || Array.isArray(p)) err("patient", "must be an object {family?, given?, birthDate?} or null");
    else {
      for (const k of Object.keys(p)) if (!["family", "given", "birthDate"].includes(k)) err(`patient.${k}`, "is not carried; the card holds only family, given names and birth date");
      const nameOk = (v: unknown, path: string) => {
        const pl = labelProblem(v);
        if (pl) err(path, `name ${pl.replace("label", "name")}`);
        else if ([...(v as string)].length > LIMITS.patientNameMaxChars) err(path, `has ${[...(v as string)].length} characters (limit ${LIMITS.patientNameMaxChars})`);
      };
      if (p.family != null) nameOk(p.family, "patient.family");
      if (p.given != null) {
        if (!Array.isArray(p.given)) err("patient.given", "must be an array of names");
        else {
          if (p.given.length > LIMITS.patientGivenMax) err("patient.given", `has ${p.given.length} names (limit ${LIMITS.patientGivenMax})`);
          p.given.forEach((g: unknown, i: number) => nameOk(g, `patient.given[${i}]`));
        }
      }
      if (p.birthDate != null) {
        const ok = typeof p.birthDate === "string" && (/^\d{4}$/.test(p.birthDate) || (/^\d{4}-\d{2}$/.test(p.birthDate) && isDate(p.birthDate + "-01")) || isDate(p.birthDate));
        if (!ok) err("patient.birthDate", `${JSON.stringify(p.birthDate)} is not a FHIR date (YYYY, YYYY-MM or YYYY-MM-DD)`);
        else if (p.birthDate < "1900" || (startOk && p.birthDate > m.start)) err("patient.birthDate", `${p.birthDate} is not between 1900 and the window start`);
      }
    }
  }

  if (m.reduced != null && typeof m.reduced !== "boolean") err("reduced", `${JSON.stringify(m.reduced)} is not true, false or null`);
  if (m.source != null) {
    if (!isObj(m.source)) err("source", "must be an object {name, version?} or null");
    else {
      fields(m.source, "source", ["name", "version"]);
      const t = (v: unknown, path: string, max: number) => {
        const pl = labelProblem(v);
        if (pl) err(path, pl);
        else if ([...(v as string)].length > max) err(path, `has ${[...(v as string)].length} characters (limit ${max})`);
      };
      t(m.source.name, "source.name", SOURCE_NAME_MAX);
      if (m.source.version != null) t(m.source.version, "source.version", SOURCE_VERSION_MAX);
    }
  }
  const windowEnd = startOk ? addDays(m.start, n - 1) : "9999-12-31";
  const partialDateOk = (v: unknown, what: string): string | null => {
    if (!isPartialDate(v)) return `${JSON.stringify(v)} is not a FHIR date (YYYY, YYYY-MM or YYYY-MM-DD)`;
    if (v < "1900") return `${what} ${v} is before 1900`;
    if (firstDayOf(v) > windowEnd) return `${what} ${v} is after the window`;
    return null;
  };

  const arr = (name: string, a: unknown, perDay = true): any[] | null => {
    if (a == null) return null;
    if (!Array.isArray(a)) { err(name, "must be an array"); return null; }
    if (perDay && a.length > n) err(name, `has ${a.length} entries for a ${n}-day window`);
    return a;
  };
  /** One day in the entries form: each entry {value, time?}. Entries are what was recorded: repeats and disagreements included. */
  const checkEntries = (dp: string, d: number, slot: any[], ok: (v: any) => string | null) => {
    slot.forEach((e, j) => {
      const ep = `${dp}[${j}]`;
      if (!hasValueField(e)) return err(ep, "must be an entry {value, time?}: a day is written either as plain values or as entries, never both", d);
      fields(e, ep, ["value", "time"]);
      if (e.time != null) { const tp = timeProblem(e.time); if (tp) err(`${ep}.time`, tp, d); }
      if (e.value == null) return err(`${ep}.value`, "is required: an entry without a value is no entry", d);
      const p = ok(e.value);
      if (p) return err(`${ep}.value`, p, d);
    });
  };
  const checkSeries = (name: string, a: unknown, ok: (v: any) => string | null) =>
    arr(name, a)?.forEach((v, i) => {
      if (v == null) return;
      if (isEntryDay(v)) return checkEntries(`${name}[${i}]`, i, v, ok);
      const p = ok(v);
      if (p) err(`${name}[${i}]`, p, i);
    });
  const enumOk = (vals: readonly string[]) => (v: any) => (vals.includes(v) ? null : `${JSON.stringify(v)} is not one of ${vals.join(", ")}`);
  const codedOk = (series: CodedSeries) => (v: any) => {
    if (typeof v !== "string") return `${JSON.stringify(v)} must be a level name or a concept key`;
    if (isLevelName(series, v)) return null;
    const p = conceptProblem(canonKey(v));
    return p ? `${JSON.stringify(v)} is neither a level (${LEVEL_NAMES[series].join(", ")}) nor a valid concept key: ${p}` : null;
  };

  checkSeries("bleeding", m.bleeding, enumOk(BLEEDING));
  checkSeries("volume", m.volume, (v) => (isInt(v) && v >= 0 && v <= VOLUME_MAX_ML ? null : `${JSON.stringify(v)} is not a whole number of mL in 0..${VOLUME_MAX_ML}`));
  checkSeries("pain", m.pain, (v) => (isInt(v) && v >= 0 && v <= 10 ? null : `${JSON.stringify(v)} is not an integer 0..10 (LOINC 72514-3 is a 0-10 scale; use a custom quantity series for other scales)`));
  for (const s of CODED_SERIES) checkSeries(s, (m as any)[s], codedOk(s));
  checkSeries("sleep", m.sleep, (v) => (isInt(v) && v >= 0 && v <= SLEEP_MAX_MIN ? null : `${JSON.stringify(v)} is not an integer number of minutes 0..${SLEEP_MAX_MIN}`));
  checkSeries("pill", m.pill, enumOk(PILL_LOG));

  // a set day written plain may list an item more than once: each listing is an entry
  const checkSets = (name: string, a: unknown, check: (v: any) => string | null) =>
    arr(name, a)?.forEach((day, i) => {
      if (day == null) return;
      if (isEntryDay(day)) return checkEntries(`${name}[${i}]`, i, day, check);
      if (!Array.isArray(day)) return err(`${name}[${i}]`, "must be an array", i);
      day.forEach((v: any, j: number) => {
        const p = check(v);
        if (p) err(`${name}[${i}][${j}]`, p, i);
      });
    });
  const conceptOk = (v: any) => { const p = conceptProblem(canonKey(v)); return p ? `${JSON.stringify(v)}: ${p}` : null; };
  checkSets("symptoms", m.symptoms, conceptOk);
  checkSets("medications", m.medications, (v) => {
    if (!isObj(v)) return "must be {code, status, dose?}";
    const bad = Object.keys(v).filter((k) => k !== "code" && k !== "status" && k !== "dose");
    if (bad.length) return `unknown field(s) ${bad.join(", ")} (allowed: code, status, dose)`;
    if (!MED_STATUS.includes(v.status)) return `status ${JSON.stringify(v.status)} is not ${MED_STATUS.join(" or ")}`;
    const cp = conceptOk(v.code);
    if (cp) return cp;
    if (v.dose != null) {
      if (!isObj(v.dose)) return "dose must be {value, scale, unit}";
      const dbad = Object.keys(v.dose).filter((k) => k !== "value" && k !== "scale" && k !== "unit");
      if (dbad.length) return `dose has unknown field(s) ${dbad.join(", ")}`;
      if (!isInt(v.dose.scale) || v.dose.scale < 0 || v.dose.scale > LIMITS.quantityMaxScale) return `dose.scale must be 0..${LIMITS.quantityMaxScale}`;
      const maxV = Math.min(LIMITS.quantityLimit - 1, Math.floor(LIMITS.quantityMaxAbs / 10 ** (LIMITS.quantityMaxScale - v.dose.scale)));
      if (!isInt(v.dose.value) || v.dose.value <= 0 || v.dose.value > maxV) return `dose.value must be a positive integer <= ${maxV}`;
      if (typeof v.dose.unit !== "string" || !v.dose.unit || v.dose.unit.length > LIMITS.unitMaxChars || !UNIT_RE.test(v.dose.unit)) return "dose.unit must be a valid UCUM unit code";
    }
    return null;
  });

  const checkTempSeries = (name: string, a: unknown, r: [number, number]) =>
    arr(name, a)?.forEach((v, i) => {
      if (v == null) return;
      const valOk = (x: any) => (isInt(x) && x >= r[0] && x <= r[1] ? null : `${JSON.stringify(x)} is not an integer number of hundredths in ${r[0]}..${r[1]}`);
      if (isEntryDay(v)) {
        (v as any[]).forEach((e, j) => {
          const ep = `${name}[${i}][${j}]`;
          if (!hasValueField(e)) return err(ep, "must be {value, time?, excluded?, excludeReason?}", i);
          fields(e, ep, ["value", "time", "excluded", "excludeReason"]);
          if (e.time != null) { const tp = timeProblem(e.time); if (tp) err(`${ep}.time`, tp, i); }
          const vp = valOk(e.value);
          if (vp) err(`${ep}.value`, vp, i);
          if (e.excluded != null && typeof e.excluded !== "boolean") err(`${ep}.excluded`, "must be boolean or null", i);
          if (e.excludeReason != null) {
            if (e.excluded !== true) err(`${ep}.excludeReason`, "excludeReason requires excluded: true", i);
            else if (typeof e.excludeReason !== "string") err(`${ep}.excludeReason`, "must be a reason name or concept key", i);
            else if (!(EXCLUDE_REASON as readonly string[]).includes(e.excludeReason)) {
              const cp = conceptProblem(canonKey(e.excludeReason));
              if (cp) err(`${ep}.excludeReason`, cp, i);
            }
          }
        });
        return;
      }
      const p = valOk(v);
      if (p) err(`${name}[${i}]`, p, i);
    });

  if (m.bbt != null && !isObj(m.bbt)) err("bbt", "must be an object {unit, values} or null");
  else if (m.bbt != null) {
    const b = m.bbt;
    fields(b, "bbt", ["unit", "values"]);
    if (b.unit !== "Cel" && b.unit !== "[degF]") err("bbt.unit", `${JSON.stringify(b.unit)} is not Cel or [degF] (another temperature series can be a custom quantity series)`);
    const r = BBT_RANGE[b.unit] ?? [0, 0];
    checkTempSeries("bbt.values", b.values, r);
  }

  if (m.skinTemp != null && !isObj(m.skinTemp)) err("skinTemp", "must be an object {kind, unit, values} or null");
  else if (m.skinTemp != null) {
    const t = m.skinTemp;
    fields(t, "skinTemp", ["kind", "unit", "values"]);
    if (!SKIN_TEMP_KIND.includes(t.kind)) err("skinTemp.kind", `${JSON.stringify(t.kind)} is not ${SKIN_TEMP_KIND.join(" or ")}`);
    if (t.unit !== "Cel" && t.unit !== "[degF]") err("skinTemp.unit", `${JSON.stringify(t.unit)} is not Cel or [degF]`);
    const r = SKIN_TEMP_RANGE[t.kind as SkinTempKind]?.[t.unit as SkinTemp["unit"]] ?? [0, -1];
    checkTempSeries("skinTemp.values", t.values, r);
  }

  // conditions
  const conditions = arr("conditions", m.conditions, false) ?? [];
  conditions.forEach((c: any, i: number) => {
    const p = `conditions[${i}]`;
    if (!isObj(c)) return err(p, "must be {code, status?, onset?}");
    fields(c, p, ["code", "status", "onset"]);
    const pc = conceptOk(c.code);
    if (pc) err(`${p}.code`, pc);
    if (c.status != null && !CONDITION_STATUS.includes(c.status)) err(`${p}.status`, `${JSON.stringify(c.status)} is not ${CONDITION_STATUS.join(" or ")} (omit when not stated)`);
    if (c.onset != null) { const pd = partialDateOk(c.onset, "onset"); if (pd) err(`${p}.onset`, pd); }
  });

  // logging completeness
  const coverage = arr("coverage", m.coverage, false) ?? [];
  coverage.forEach((c: any, i: number) => {
    const p = `coverage[${i}]`;
    if (!isObj(c)) return err(p, "must be {series, start, end, status}");
    fields(c, p, ["series", "start", "end", "status"]);
    if (typeof c.series !== "string" || (!(COVERAGE_SERIES as readonly string[]).includes(c.series) && conceptProblem(canonKey(c.series))))
      err(`${p}.series`, `${JSON.stringify(c.series)} is neither one of ${COVERAGE_SERIES.join(", ")} nor a custom series code`);
    if (!COVERAGE_STATUS.includes(c.status)) err(`${p}.status`, `${JSON.stringify(c.status)} is not ${COVERAGE_STATUS.join(", ")}`);
    if (!isInt(c.start) || !isInt(c.end) || c.start < 0 || c.end >= n || c.start > c.end) err(p, `start ${c.start} / end ${c.end} must be integers with 0 ≤ start ≤ end ≤ ${n - 1}`);
  });
  const absSt = absoluteSkinTemp(m.skinTemp);
  for (let i = 0; i < coverage.length; i++) for (let j = i + 1; j < coverage.length; j++) {
    const a = coverage[i], b = coverage[j];
    if (isObj(a) && isObj(b) && typeof a.series === "string" && typeof b.series === "string" && coverageSeriesOf(a.series, absSt) === coverageSeriesOf(b.series, absSt) && a.start <= b.end && b.start <= a.end)
      err(`coverage[${j}]`, `overlaps coverage[${i}] for the same series; a series has one status per day`);
  }

  // screening answers
  const answers = arr("answers", m.answers, false) ?? [];
  answers.forEach((a: any, i: number) => {
    const p = `answers[${i}]`;
    if (!isObj(a)) return err(p, "must be {question, day, value}");
    fields(a, p, ["question", "day", "value", "time"]);
    if (a.time != null) { const tp = timeProblem(a.time); if (tp) err(`${p}.time`, tp); }
    if (!QUESTION_NAMES.includes(a.question)) return err(`${p}.question`, `${JSON.stringify(a.question)} is not one of ${QUESTION_NAMES.join(", ")}`);
    if (!isInt(a.day) || a.day < 0 || a.day >= n) err(`${p}.day`, `${JSON.stringify(a.day)} is not an integer 0..${n - 1}`);
    const q = a.question as Question;
    if (isCodedQuestion(q)) {
      if (typeof a.value !== "string" || (!answerNames(q).includes(a.value) && conceptProblem(canonKey(a.value))))
        err(`${p}.value`, `${JSON.stringify(a.value)} is neither an answer (${answerNames(q).join(", ")}) nor a valid concept key`);
    } else {
      const r = (QUESTIONS[q] as any).range as [number, number];
      if (!isInt(a.value) || a.value < r[0] || a.value > r[1]) err(`${p}.value`, `${JSON.stringify(a.value)} is not an integer in ${r[0]}..${r[1]}`);
    }
  });

  // intervals and procedures
  const intervals = arr("intervals", m.intervals, false) ?? [];
  if (intervals.length > LIMITS.maxIntervals) err("intervals", `has ${intervals.length} intervals (limit ${LIMITS.maxIntervals})`);
  intervals.forEach((x: any, i: number) => {
    const p = `intervals[${i}]`;
    if (!isObj(x)) return err(p, "must be {kind, start, end} or {code, value, start, end}");
    if ("kind" in x && ("code" in x || "value" in x)) err(p, "has both kind and code/value; use one form");
    fields(x, p, "kind" in x ? ["kind", "start", "end"] : ["code", "value", "start", "end"]);
    if ("kind" in x) { if (!INTERVAL_KIND.includes(x.kind)) err(p, `kind ${JSON.stringify(x.kind)} is not one of ${INTERVAL_KIND.join(", ")} (use {code, value} for others)`); }
    else if ("code" in x) {
      const c = canonKey(x.code);
      const pc = conceptProblem(c), pv = conceptProblem(canonKey(x.value));
      if (pc) err(`${p}.code`, pc); if (pv) err(`${p}.value`, pv);
      if (RESERVED_SERIES_CODES.has(c) && ![OBS.contraception, OBS.pregnancy, OBS.lactation].some((o) => conceptKey(o.system, o.code) === c))
        err(`${p}.code`, `${c} is a built-in per-day series code and cannot be an interval code`);
      if (R4_VITAL_SIGN_CODES.has(c)) err(`${p}.code`, `${c} is an R4 vital-sign code, which requires a subject and category this card does not emit`);
    } else err(p, "must be {kind, start, end} or {code, value, start, end}");
    if (!isInt(x?.start) || !isInt(x?.end) || x.start < 0 || x.end >= n || x.start > x.end) err(p, `start ${x?.start} / end ${x?.end} must be integers with 0 ≤ start ≤ end ≤ ${n - 1}`);
  });
  // intervals of one state may overlap: normalize merges them
  const procedures = arr("procedures", m.procedures, false) ?? [];
  if (procedures.length > LIMITS.maxProcedures) err("procedures", `has ${procedures.length} procedures (limit ${LIMITS.maxProcedures})`);
  procedures.forEach((x: any, i: number) => {
    const p = `procedures[${i}]`;
    if (!isObj(x)) return err(p, "must be {kind, date} or {code, date}");
    if ("kind" in x && "code" in x) err(p, "has both kind and code; use one form");
    fields(x, p, "kind" in x ? ["kind", "date", "time"] : ["code", "date", "time"]);
    if (x.time != null) {
      const tp = timeProblem(x.time);
      if (tp) err(`${p}.time`, tp);
      else if (startOk && !(typeof x.date === "string" && x.date.length === 10 && x.date >= m.start)) err(`${p}.time`, "a time of day only on a procedure dated inside the window");
    }
    if ("kind" in x) { if (!PROCEDURE.includes(x.kind)) err(p, `kind ${JSON.stringify(x.kind)} is not one of ${PROCEDURE.join(", ")} (use {code} for others)`); }
    else if ("code" in x) { const pc = conceptProblem(canonKey(x.code)); if (pc) err(`${p}.code`, pc); }
    else err(p, "must be {kind, date} or {code, date}");
    const pd = partialDateOk(x.date, "date");
    if (pd) err(`${p}.date`, pd);
    else if (startOk && x.date.length < 10 && lastDayOf(x.date) >= m.start)
      err(`${p}.date`, `${x.date} overlaps the window; a procedure inside the window needs a full date YYYY-MM-DD (a partial date is only for history before ${m.start})`);
  });

  // custom series
  const custom = arr("custom", m.custom, false) ?? [];
  if (custom.length > LIMITS.maxCustomSeries) err("custom", `has ${custom.length} custom series (limit ${LIMITS.maxCustomSeries})`);
  const seenC = new Set<string>();
  custom.forEach((c: any, i: number) => {
    const p = `custom[${i}]`;
    if (!isObj(c)) return err(p, "must be {code, shape, values} (plus unit and scale for quantity, components for components)");
    fields(c, p, c.shape === "quantity" ? ["code", "shape", "unit", "scale", "values"] : c.shape === "components" ? ["code", "shape", "components", "values"] : ["code", "shape", "values"]);
    const code = canonKey(c?.code);
    const pc = conceptProblem(code);
    if (pc) err(`${p}.code`, pc);
    else if (RESERVED_SERIES_CODES.has(code)) err(`${p}.code`, `${code} is the code of a built-in series; put the values in that built-in (its coded values accept any concept as an escape)`);
    if (seenC.has(code)) err(`${p}.code`, `another custom series already uses ${code}; one series per code`);
    seenC.add(code);
    const unitOk = (u: unknown) => typeof u === "string" && UNIT_RE.test(u) && u.length <= LIMITS.unitMaxChars;
    const unitMsg = (u: unknown) => `${JSON.stringify(u)} is not a UCUM code (printable ASCII without spaces, ≤ ${LIMITS.unitMaxChars} characters)`;
    const scaleOk = (v: unknown) => isInt(v) && v >= 0 && v <= LIMITS.quantityMaxScale;
    /** A quantity at a scale: the value v / 10^scale is below LIMITS.quantityLimit in magnitude. */
    const qtyOk = (scale: unknown) => { const sc = scaleOk(scale) ? (scale as number) : 0; const max = LIMITS.quantityLimit * 10 ** sc; return (v: any) => (isInt(v) && Math.abs(v) < max ? null : `${JSON.stringify(v)} is not an integer with |v / 10^${sc}| < ${LIMITS.quantityLimit.toLocaleString("en-US")}`); };
    if (c?.shape === "boolean") checkSeries(`${p}.values`, c.values, (v) => (typeof v === "boolean" ? null : `${JSON.stringify(v)} is not true, false or null`));
    else if (c?.shape === "coded") checkSets(`${p}.values`, c.values, conceptOk);
    else if (c?.shape === "quantity") {
      if (!unitOk(c.unit)) err(`${p}.unit`, unitMsg(c.unit));
      if (!scaleOk(c.scale)) err(`${p}.scale`, `${JSON.stringify(c.scale)} is not an integer 0..${LIMITS.quantityMaxScale}`);
      checkSeries(`${p}.values`, c.values, qtyOk(c.scale));
    } else if (c?.shape === "components") {
      const comps = Array.isArray(c.components) ? c.components : null;
      if (!comps || comps.length < 1 || comps.length > LIMITS.maxComponents) err(`${p}.components`, `must be an array of 1..${LIMITS.maxComponents} components {code, shape} (plus unit and scale for quantity)`);
      const seenK = new Set<string>();
      const checks: ((v: any) => string | null)[] = [];
      (comps ?? []).forEach((k: any, j: number) => {
        const q = `${p}.components[${j}]`;
        if (!isObj(k)) { checks.push(() => null); return err(q, "must be {code, shape} (plus unit and scale for quantity)"); }
        fields(k, q, k.shape === "quantity" ? ["code", "shape", "unit", "scale"] : ["code", "shape"]);
        const kc = canonKey(k.code), kp = conceptProblem(kc);
        if (kp) err(`${q}.code`, kp);
        else if (seenK.has(kc)) err(`${q}.code`, `another component of this series already uses ${kc}`);
        seenK.add(kc);
        if (k.shape === "boolean") checks.push((v) => (typeof v === "boolean" ? null : `${JSON.stringify(v)} is not true, false or null`));
        else if (k.shape === "coded") checks.push(conceptOk);
        else if (k.shape === "quantity") {
          if (!unitOk(k.unit)) err(`${q}.unit`, unitMsg(k.unit));
          else if (R4_VITAL_SIGN_CODES.has(code) && !UCUM_VITALS_COMMON.includes(k.unit))
            err(`${q}.unit`, `${JSON.stringify(k.unit)}: a vital sign's quantity components use one of ${UCUM_VITALS_COMMON.join(", ")} (the R4 vital-signs profile binds them)`);
          if (!scaleOk(k.scale)) err(`${q}.scale`, `${JSON.stringify(k.scale)} is not an integer 0..${LIMITS.quantityMaxScale}`);
          checks.push(qtyOk(k.scale));
        } else { checks.push(() => null); err(`${q}.shape`, `${JSON.stringify(k.shape)} is not boolean, coded or quantity`); }
      });
      const readingOk = (r: any): string | null => {
        if (!Array.isArray(r) || (comps && r.length !== comps.length)) return `must be an array with one entry per component (${comps?.length ?? "?"})`;
        for (let j = 0; j < r.length; j++) if (r[j] != null) { const pr = checks[j]?.(r[j]); if (pr) return `component ${j}: ${pr}`; }
        return r.some((v: any) => v != null) ? null : "records no component";
      };
      arr(`${p}.values`, c.values)?.forEach((r: any, d: number) => {
        if (r == null) return;
        if (isEntryDay(r)) return checkEntries(`${p}.values[${d}]`, d, r, readingOk);
        if (!Array.isArray(r) || (comps && r.length !== comps.length)) return err(`${p}.values[${d}]`, `must be an array with one entry per component (${comps?.length ?? "?"}) or null`, d);
        r.forEach((v: any, j: number) => { if (v != null) { const pr = checks[j]?.(v); if (pr) err(`${p}.values[${d}][${j}]`, pr, d); } });
      });
    } else err(`${p}.shape`, `${JSON.stringify(c?.shape)} is not boolean, coded, quantity or components`);
    // a code with its own R4 vital-signs profile: the profile's unit or components
    const prof = pc ? undefined : VITAL_SIGN_PROFILES[code];
    if (prof?.units && !(c?.shape === "quantity" && prof.units.includes(c.unit)))
      err(c?.shape === "quantity" ? `${p}.unit` : `${p}.shape`, `${code} is a vital sign with the R4 ${prof.profile} profile: a quantity series in ${prof.units.join(" or ")}`);
    if (prof?.components) {
      if (c?.shape !== "components") err(`${p}.shape`, `${code} is a vital sign with the R4 ${prof.profile} profile: a components series (${Object.keys(prof.components).join(", ")})`);
      else if (Array.isArray(c.components)) c.components.forEach((k: any, j: number) => {
        const us = isObj(k) ? prof.components![canonKey(k.code)] : undefined;
        if (us && !(k.shape === "quantity" && us.includes(k.unit)))
          err(k.shape === "quantity" ? `${p}.components[${j}].unit` : `${p}.components[${j}].shape`, `${canonKey(k.code)} in the R4 ${prof.profile} profile is a quantity in ${us.join(" or ")}`);
      });
    }
  });

  // a component code has one shape (and for a quantity one unit) on the whole card
  const compDef = new Map<string, string>();
  custom.forEach((c: any, i: number) => {
    if (!isObj(c) || c.shape !== "components" || !Array.isArray(c.components)) return;
    c.components.forEach((k: any, j: number) => {
      if (!isObj(k) || typeof k.code !== "string" || conceptProblem(canonKey(k.code))) return;
      const kc = canonKey(k.code), def = `${k.shape}|${k.shape === "quantity" ? k.unit : ""}`;
      if (compDef.has(kc) && compDef.get(kc) !== def) err(`custom[${i}].components[${j}]`, `${kc} is a component of another series with another shape or unit; a component code has one shape and unit on the card`);
      else compDef.set(kc, def);
    });
  });

  // labels
  const labels = m.labels ?? {};
  if (typeof labels !== "object" || Array.isArray(labels)) err("labels", "must be an object");
  else {
    const keys = Object.keys(labels);
    if (keys.length > LIMITS.maxLabels) err("labels", `has ${keys.length} labels (limit ${LIMITS.maxLabels})`);
    for (const key of keys) {
      const pk = conceptProblem(canonKey(key));
      if (pk) { err(`labels[${JSON.stringify(key)}]`, pk); continue; }
      if (BUILTIN_CONCEPTS.has(canonKey(key))) err(`labels[${JSON.stringify(key)}]`, `${key} is a built-in concept; built-ins carry no label`);
      else if (WELL_KNOWN_SYSTEMS.includes(parseConcept(canonKey(key)).system))
        err(`labels[${JSON.stringify(key)}]`, `${key} is in a well-known terminology; receivers look its display up, and a label that is not one of its official displays fails validation ("Wrong Display Name"). Labels are for concepts in other code systems.`);
      const pl = labelProblem((labels as any)[key]);
      if (pl) err(`labels[${JSON.stringify(key)}]`, `label ${pl}`);
    }
  }

  if (out.every((p) => p.level !== "error")) {
    const facts = countFacts(m);
    if (facts > MAX_FACTS) err("", `the model has ${facts} facts (limit ${MAX_FACTS})`);
    const mentioned = Object.keys(labels).length ? mentionedEscapes(normalize(m)) : new Set<string>();
    const unused = Object.keys(labels).filter((k) => !mentioned.has(canonKey(k)));
    if (unused.length) warn("labels", `labels for concepts that appear nowhere are dropped: ${unused.slice(0, 5).join(", ")}${unused.length > 5 ? "…" : ""}`);
  }
  return out;
}

export const errors = (m: CycleYear) => validate(m).filter((p) => p.level === "error");

/**
 * Validate model JSON *text*. Adds what a parsed value cannot show: every number
 * must be spelled as a plain integer (-?(0|[1-9][0-9]*), and not "-0"). "2.0",
 * "1e3", "1e-400" and "-0" are rejected here even though JSON.parse turns them
 * into integers (or 0). Then parses and runs validate().
 */
export function validateJson(text: string): Problem[] {
  const out: Problem[] = [];
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) { if (ch === "\\") i++; else if (ch === '"') inString = false; continue; }
    if (ch === '"') { inString = true; continue; }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const tok = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i))?.[0] ?? ch;
      if (!/^-?(0|[1-9]\d*)$/.test(tok) || tok === "-0")
        out.push({ level: "error", path: `@${i}`, message: `number "${tok}" at character ${i} is not a plain integer; the model JSON allows only -?(0|[1-9][0-9]*) and not -0` });
      i += tok.length - 1;
    }
  }
  let m: unknown;
  try { m = JSON.parse(text); } catch (e) { return [...out, { level: "error", path: "", message: `not JSON: ${String(e)}` }]; }
  return [...out, ...validate(m as CycleYear)];
}

/**
 * Number of facts: the Bundle's entries other than the Patient, the Device (when there
 * is a source) and the window, except that a reading with components counts one fact
 * per recorded component (it is one entry).
 */
export function countFacts(m: CycleYear): number {
  let c = 0;
  for (const sr of perDaySeries(m)) for (const slot of sr.slots) for (const e of dayEntries(slot, sr.set)) {
    if (sr.name === "bleeding") c += e.value === "no-bleeding" || e.value === "bleeding" ? 1 : 2;
    else if (Array.isArray(e.value) && !sr.set) c += e.value.filter((v: unknown) => v != null).length; // a reading: one fact per recorded component
    else c++;
  }
  c += (m.intervals ?? []).length + (m.procedures ?? []).length + (m.conditions ?? []).length + (m.coverage ?? []).length + (m.answers ?? []).length;
  return c;
}
