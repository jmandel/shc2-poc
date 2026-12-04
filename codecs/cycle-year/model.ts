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
  CustomQuantitySeries, CustomSeries, CycleYear, Interval, IntervalKind, MedEntry, PatientInfo, Procedure, ProcedureKind, Question, SkinTemp, SkinTempKind, Source,
  CustomComponentsSeries, CustomComponent, ComponentValue,
} from "./model.d.ts";
export type {
  Answer, Bbt, Bleeding, BuiltinCondition, BuiltinInterval, BuiltinMedication, BuiltinProcedure, BuiltinSymptom, Coded, CodedInterval, CodedProcedure,
  ConceptKey, ConditionEntry, ConditionStatus, Coverage, CoverageSeries, CoverageStatus, CustomBooleanSeries, CustomCodedSeries, CustomQuantitySeries,
  CustomSeries, CycleYear, DayIndex, Energy, HistoryDate, Interval, IntervalKind, MedEntry, MedStatus, Mood, Mucus, OvulationTest, PatientInfo,
  PeriodsStopped, PillLog, Procedure, ProcedureKind, Question, Sex, SkinTemp, SkinTempKind, Source, TemperatureUnit, TestResult, UsualCycleLength, YesNo,
  CustomComponentsSeries, CustomComponent, CustomBooleanComponent, CustomCodedComponent, CustomQuantityComponent, ComponentValue,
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
  m.symptoms.flat().forEach(add);
  m.medications.flat().forEach((e) => add(e.code));
  for (const s of CODED_SERIES) for (const v of m[s]) if (v != null && !isLevelName(s, v)) add(v);
  for (const iv of m.intervals) if ("code" in iv) { add(iv.code); add(iv.value); }
  for (const p of m.procedures) if ("code" in p) add(p.code);
  for (const c of m.conditions) add(c.code);
  for (const c of m.coverage) if (!(COVERAGE_SERIES as readonly string[]).includes(c.series)) add(c.series);
  for (const a of m.answers) if (typeof a.value === "string" && !answerNames(a.question).includes(a.value)) add(a.value);
  for (const c of m.custom) {
    add(c.code);
    if (c.shape === "coded") c.values.flat().forEach(add);
    if (c.shape === "components") {
      c.components.forEach((k, j) => { add(k.code); if (k.shape === "coded") for (const r of c.values) if (r?.[j] != null) add(r[j] as string); });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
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
  const rows = Array.from({ length: n }, (_, d) => (Array.isArray(c.values?.[d]) ? (c.values![d] as ComponentValue[]) : null));
  const cols = c.components.map((k, j) => {
    const col: ComponentValue[] = rows.map((r) => (r?.[j] == null ? null : k.shape === "coded" ? canonKey(r[j] as string) : r[j] === 0 ? 0 : r[j]));
    if (k.shape !== "quantity") return { def: { code: canonKey(k.code), shape: k.shape } as CustomComponent, col };
    let scale = k.scale, v = col as (number | null)[];
    while (scale > 0 && v.every((x) => x == null || x % 10 === 0)) { v = v.map((x) => (x == null ? null : x / 10)); scale--; }
    return { def: { code: canonKey(k.code), shape: "quantity", unit: k.unit, scale } as CustomComponent, col: v as ComponentValue[] };
  }).filter((x) => x.col.some((v) => v != null)).sort((a, b) => compareAnyConcept(a.def.code, b.def.code));
  if (!cols.length) return null;
  const values = Array.from({ length: n }, (_, d) => (cols.some((x) => x.col[d] != null) ? cols.map((x) => x.col[d]) : null));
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
  const series = <T>(a: (T | null | undefined)[] | undefined, f: (v: T) => T = (v) => v): (T | null)[] =>
    Array.from({ length: n }, (_, i) => (a?.[i] == null ? null : noNegZero(f(a[i] as T))));
  const sets = <T>(a: T[][] | undefined, cmp: (x: T, y: T) => number, f: (v: T) => T = (v) => v): T[][] =>
    Array.from({ length: n }, (_, i) => (a?.[i] ?? []).map(f).sort(cmp));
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
    .sort((a, b) => compareCondition(a.code, b.code));
  const seriesIdx = (s: string) => { const i = (COVERAGE_SERIES as readonly string[]).indexOf(s); return i < 0 ? COVERAGE_SERIES.length : i; };
  out.coverage = (m.coverage ?? []).map((c): Coverage => ({ series: coverageSeriesOf(c.series, absoluteSkinTemp(m.skinTemp)), start: c.start, end: c.end, status: c.status }))
    .sort((a, b) => seriesIdx(a.series) - seriesIdx(b.series) || (seriesIdx(a.series) === COVERAGE_SERIES.length ? compareAnyConcept(a.series, b.series) : 0) || a.start - b.start);
  out.bleeding = series(m.bleeding);
  out.volume = series(m.volume);
  out.pain = series(m.pain);
  out.symptoms = sets(m.symptoms, compareSymptom, canonKey);
  if (m.bbt && m.bbt.values.some((v) => v != null)) out.bbt = { unit: m.bbt.unit, time: m.bbt.time ?? null, offset: m.bbt.offset ?? null, values: series(m.bbt.values) };
  if (m.skinTemp && m.skinTemp.values.some((v) => v != null)) out.skinTemp = { kind: m.skinTemp.kind, unit: m.skinTemp.unit, values: series(m.skinTemp.values) };
  for (const s of CODED_SERIES) (out as any)[s] = series((m as any)[s], (v: string) => levelOf(s, canonKey(v)));
  out.sleep = series(m.sleep);
  out.pill = series(m.pill);
  out.medications = sets(m.medications, (a, b) => compareMedication(a.code, b.code), (e) => ({ code: canonKey(e.code), status: e.status }));

  const kIdx = (x: Interval) => ("kind" in x ? INTERVAL_KIND.indexOf(x.kind) : INTERVAL_KIND.length);
  out.intervals = (m.intervals ?? []).map((x): Interval => {
    if ("kind" in x) return { kind: x.kind, start: x.start, end: x.end };
    const code = canonKey(x.code), value = canonKey(x.value), kind = intervalKindOf(code, value);
    return kind ? { kind, start: x.start, end: x.end } : { code, value, start: x.start, end: x.end };
  }).sort((a, b) => a.start - b.start || kIdx(a) - kIdx(b)
    || ("code" in a && "code" in b ? compareAnyConcept(a.code, b.code) || compareAnyConcept(a.value, b.value) : 0) || a.end - b.end);
  const pIdx = (x: Procedure) => ("kind" in x ? PROCEDURE.indexOf(x.kind) : PROCEDURE.length);
  out.procedures = (m.procedures ?? []).map((x): Procedure => {
    if ("kind" in x) return { kind: x.kind, date: x.date };
    const code = canonKey(x.code), kind = procedureKindOf(code);
    return kind ? { kind, date: x.date } : { code, date: x.date };
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || pIdx(a) - pIdx(b) || ("code" in a && "code" in b ? compareAnyConcept(a.code, b.code) : 0));
  out.answers = (m.answers ?? []).map((a): Answer => ({ question: a.question, day: a.day, value: noNegZero(answerOf(a.question, a.value)) }))
    .sort((a, b) => a.day - b.day || QUESTION_NAMES.indexOf(a.question) - QUESTION_NAMES.indexOf(b.question));

  out.custom = (m.custom ?? []).map((c): CustomSeries | null => {
    const code = canonKey(c.code);
    if (c.shape === "boolean") { const v = series(c.values); return v.some((x) => x != null) ? { code, shape: "boolean", values: v } : null; }
    if (c.shape === "coded") { const v = sets(c.values, compareAnyConcept, canonKey); return v.some((x) => x.length) ? { code, shape: "coded", values: v } : null; }
    if (c.shape === "components") return normalizeComponents(code, c, n);
    let v = series(c.values), scale = c.scale;
    if (!v.some((x) => x != null)) return null;
    while (scale > 0 && v.every((x) => x == null || x % 10 === 0)) { v = v.map((x) => (x == null ? null : x / 10)); scale--; }
    return { code, shape: "quantity", unit: c.unit, scale, values: v };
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
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const OFFSET_RE = /^[+-](0\d|1[0-4]):(00|15|30|45)$/;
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
    if (depth > 6) return;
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
  const checkSeries = (name: string, a: unknown, ok: (v: any) => string | null) =>
    arr(name, a)?.forEach((v, i) => { if (v != null) { const p = ok(v); if (p) err(`${name}[${i}]`, p, i); } });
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

  const checkSets = (name: string, a: unknown, check: (v: any) => string | null, key: (v: any) => string) =>
    arr(name, a)?.forEach((day, i) => {
      if (day == null) return;
      if (!Array.isArray(day)) return err(`${name}[${i}]`, "must be an array", i);
      if (day.length > LIMITS.maxPerDaySet) err(`${name}[${i}]`, `has ${day.length} entries (limit ${LIMITS.maxPerDaySet} per day)`, i);
      const seen = new Set<string>();
      day.forEach((v: any, j: number) => {
        const p = check(v);
        if (p) return err(`${name}[${i}][${j}]`, p, i);
        const kk = canonKey(key(v));
        if (seen.has(kk)) err(`${name}[${i}][${j}]`, `duplicate ${kk} on one day`, i);
        seen.add(kk);
      });
    });
  const conceptOk = (v: any) => { const p = conceptProblem(canonKey(v)); return p ? `${JSON.stringify(v)}: ${p}` : null; };
  checkSets("symptoms", m.symptoms, conceptOk, (v) => v);
  checkSets("medications", m.medications, (v) =>
    !isObj(v) ? "must be {code, status}" : Object.keys(v).some((k) => k !== "code" && k !== "status") ? `unknown field(s) ${Object.keys(v).filter((k) => k !== "code" && k !== "status").join(", ")} (allowed: code, status)` : !MED_STATUS.includes(v.status) ? `status ${JSON.stringify(v.status)} is not ${MED_STATUS.join(" or ")}` : conceptOk(v.code), (v) => v.code);

  if (m.bbt != null && !isObj(m.bbt)) err("bbt", "must be an object {unit, time, offset, values} or null");
  else if (m.bbt != null) {
    const b = m.bbt;
    fields(b, "bbt", ["unit", "time", "offset", "values"]);
    if (b.unit !== "Cel" && b.unit !== "[degF]") err("bbt.unit", `${JSON.stringify(b.unit)} is not Cel or [degF] (another temperature series can be a custom quantity series)`);
    if ((b.time == null) !== (b.offset == null)) err("bbt.time", "time and offset must both be present or both absent");
    if (b.time != null && !TIME_RE.test(b.time)) err("bbt.time", `${JSON.stringify(b.time)} is not HH:MM`);
    if (b.offset != null && (!OFFSET_RE.test(b.offset) || b.offset === "-00:00")) err("bbt.offset", `${JSON.stringify(b.offset)} is not ±HH:MM (hours ≤ 14, minutes 00/15/30/45, not -00:00)`);
    const r = BBT_RANGE[b.unit] ?? [0, 0];
    checkSeries("bbt.values", b.values, (v) => (isInt(v) && v >= r[0] && v <= r[1] ? null : `${JSON.stringify(v)} is not an integer number of hundredths in ${r[0]}..${r[1]}`));
  }

  if (m.skinTemp != null && !isObj(m.skinTemp)) err("skinTemp", "must be an object {kind, unit, values} or null");
  else if (m.skinTemp != null) {
    const t = m.skinTemp;
    fields(t, "skinTemp", ["kind", "unit", "values"]);
    if (!SKIN_TEMP_KIND.includes(t.kind)) err("skinTemp.kind", `${JSON.stringify(t.kind)} is not ${SKIN_TEMP_KIND.join(" or ")}`);
    if (t.unit !== "Cel" && t.unit !== "[degF]") err("skinTemp.unit", `${JSON.stringify(t.unit)} is not Cel or [degF]`);
    const r = SKIN_TEMP_RANGE[t.kind as SkinTempKind]?.[t.unit as SkinTemp["unit"]] ?? [0, -1];
    checkSeries("skinTemp.values", t.values, (v) => (isInt(v) && v >= r[0] && v <= r[1] ? null : `${JSON.stringify(v)} is not an integer number of hundredths in ${r[0]}..${r[1]}`));
  }

  // conditions
  const conditions = arr("conditions", m.conditions, false) ?? [];
  const seenCond = new Set<string>();
  conditions.forEach((c: any, i: number) => {
    const p = `conditions[${i}]`;
    if (!isObj(c)) return err(p, "must be {code, status?, onset?}");
    fields(c, p, ["code", "status", "onset"]);
    const pc = conceptOk(c.code);
    if (pc) err(`${p}.code`, pc);
    else { const kk = canonKey(c.code); if (seenCond.has(kk)) err(`${p}.code`, `duplicate condition ${kk}`); seenCond.add(kk); }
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
  const seenA = new Set<string>();
  answers.forEach((a: any, i: number) => {
    const p = `answers[${i}]`;
    if (!isObj(a)) return err(p, "must be {question, day, value}");
    fields(a, p, ["question", "day", "value"]);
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
    const kk = `${a.question}@${a.day}`;
    if (seenA.has(kk)) err(p, "the same question answered twice on one day", isInt(a.day) ? a.day : undefined);
    seenA.add(kk);
  });

  // intervals and procedures
  const intervals = arr("intervals", m.intervals, false) ?? [];
  if (intervals.length > LIMITS.maxIntervals) err("intervals", `has ${intervals.length} intervals (limit ${LIMITS.maxIntervals})`);
  const ivKey = (x: any) => ("kind" in x ? `${INTERVAL_CODE[x.kind as IntervalKind]?.code}|${INTERVAL_CODE[x.kind as IntervalKind]?.value}` : `${canonKey(x.code)}|${canonKey(x.value)}`);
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
  for (let i = 0; i < intervals.length; i++) for (let j = i + 1; j < intervals.length; j++) {
    const a = intervals[i], b = intervals[j];
    if (isObj(a) && isObj(b) && ivKey(a) === ivKey(b) && a.start <= b.end && b.start <= a.end) err(`intervals[${j}]`, `overlaps intervals[${i}] with the same code and value`);
  }
  const procedures = arr("procedures", m.procedures, false) ?? [];
  if (procedures.length > LIMITS.maxProcedures) err("procedures", `has ${procedures.length} procedures (limit ${LIMITS.maxProcedures})`);
  const seenP = new Set<string>();
  procedures.forEach((x: any, i: number) => {
    const p = `procedures[${i}]`;
    let key = "";
    if (!isObj(x)) return err(p, "must be {kind, date} or {code, date}");
    if ("kind" in x && "code" in x) err(p, "has both kind and code; use one form");
    fields(x, p, "kind" in x ? ["kind", "date"] : ["code", "date"]);
    if ("kind" in x) { if (!PROCEDURE.includes(x.kind)) err(p, `kind ${JSON.stringify(x.kind)} is not one of ${PROCEDURE.join(", ")} (use {code} for others)`); key = PROCEDURE_CODE[x.kind as ProcedureKind]; }
    else if ("code" in x) { const pc = conceptProblem(canonKey(x.code)); if (pc) err(`${p}.code`, pc); key = canonKey(x.code); }
    else err(p, "must be {kind, date} or {code, date}");
    const pd = partialDateOk(x.date, "date");
    if (pd) err(`${p}.date`, pd);
    else if (startOk && x.date.length < 10 && lastDayOf(x.date) >= m.start)
      err(`${p}.date`, `${x.date} overlaps the window; a procedure inside the window needs a full date YYYY-MM-DD (a partial date is only for history before ${m.start})`);
    if (seenP.has(`${key}@${x.date}`)) err(p, "the same procedure twice on one date");
    seenP.add(`${key}@${x.date}`);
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
    const qtyOk = (v: any) => (isInt(v) && Math.abs(v) <= LIMITS.quantityMaxAbs ? null : `${JSON.stringify(v)} is not an integer with |v| ≤ ${LIMITS.quantityMaxAbs}`);
    if (c?.shape === "boolean") checkSeries(`${p}.values`, c.values, (v) => (typeof v === "boolean" ? null : `${JSON.stringify(v)} is not true, false or null`));
    else if (c?.shape === "coded") checkSets(`${p}.values`, c.values, conceptOk, (v) => v);
    else if (c?.shape === "quantity") {
      if (!unitOk(c.unit)) err(`${p}.unit`, unitMsg(c.unit));
      if (!scaleOk(c.scale)) err(`${p}.scale`, `${JSON.stringify(c.scale)} is not an integer 0..${LIMITS.quantityMaxScale}`);
      checkSeries(`${p}.values`, c.values, qtyOk);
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
          checks.push(qtyOk);
        } else { checks.push(() => null); err(`${q}.shape`, `${JSON.stringify(k.shape)} is not boolean, coded or quantity`); }
      });
      arr(`${p}.values`, c.values)?.forEach((r: any, d: number) => {
        if (r == null) return;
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
    if (!(m.bleeding ?? []).some((v) => v != null)) warn("bleeding", "no bleeding fact: the Bundle will not satisfy the guide's ptmvp-bundle-bleeding-core invariant");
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
  const nn = (a?: any[]) => (a ?? []).filter((v) => v != null).length;
  let c = 0;
  for (const b of m.bleeding ?? []) if (b != null) c += b === "no-bleeding" || b === "bleeding" ? 1 : 2;
  c += nn(m.pain) + (m.symptoms ?? []).flat().length + nn(m.bbt?.values) + nn(m.sleep) + nn(m.pill);
  for (const s of CODED_SERIES) c += nn((m as any)[s]);
  c += (m.medications ?? []).flat().length + (m.intervals ?? []).length + (m.procedures ?? []).length;
  c += nn(m.volume) + nn(m.skinTemp?.values) + (m.conditions ?? []).length + (m.coverage ?? []).length + (m.answers ?? []).length;
  for (const s of m.custom ?? []) {
    if (s.shape === "coded") c += (s.values as any[][]).flat().length;
    else if (s.shape === "components") for (const r of s.values ?? []) c += Array.isArray(r) ? nn(r) : 0;
    else c += nn(s.values as any[]);
  }
  return c;
}
