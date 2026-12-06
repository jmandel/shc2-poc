/**
 * model.ts — the domain model for a "cycle-log" card: what one dense QR code
 * can say about consumer cycle tracking spanning up to 10,000 days.
 *
 * This file (with vocab.ts) is the single source of truth for the card's
 * information content. toBundle (to-bundle.ts) is a pure function of the
 * normalized model and fromBundle inverts it exactly.
 *
 * Design rule: built-in series, tables and scales are SHORTCUTS that make
 * expected content cheap; they are never the limit of what can be said.
 *   - Built-in slots use readable keywords (`SymptomKind`, `MedicationKind`,
 *     `ConditionKind`, `Mucus`, `Sex`, `Mood`, `Energy`, `ProcedureKind`,
 *     `IntervalKind`, `ExcludeReason`, coded `Answer` values) and also accept
 *     any FHIR R4 `CodeableConcept` (`{ coding: [Coding]; text?: string }` or
 *     text-only `{ text }`) as an escape.
 *   - Anything without a built-in slot goes into a custom series with one of
 *     four `valueType` kinds (`"boolean"`, `"coded"`, `"quantity"`, `"components"`),
 *     or a custom interval or procedure.
 *   - Any non-built-in escape coding may carry `display` and/or `CodeableConcept.text`,
 *     and text-only `{ text }` concepts require no synthetic code-system URI.
 * What remains unrepresentable is listed in EXPRESSIVENESS.md.
 */
import {
  BLEEDING, BUILTIN_CONCEPTS, BUILTIN_CONDITIONS, BUILTIN_DISPLAY_KEYS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS,
  CODED_SERIES, CONDITION_INDEX, CONDITION_KEY_BY_KIND, CONDITION_KIND, CONDITION_KIND_BY_KEY, CONDITION_STATUS,
  ENERGY, EXCLUDE_REASON, EXCLUDE_REASON_BY_KEY, EXCLUDE_REASON_COMP, EXCLUDE_REASON_KEY, EXCLUDED_COMP, FLOW_BY_KEY, FLOW_VALUE,
  INTERVAL_CODE, INTERVAL_KIND, LEVELS, LEVEL_NAMES, LIMITS, MED_STATUS, MEDICATION_INDEX, MEDICATION_KEY_BY_KIND,
  MEDICATION_KIND, MEDICATION_KIND_BY_KEY, MOOD, MUCUS, OBS, OVULATION_TEST, PILL_LOG, PROCEDURE, PROCEDURE_CODE,
  QUESTIONS, QUESTION_NAMES, R4_VITAL_SIGN_CODES, RESERVED_SERIES_CODES, SEX, SHL_LIMITS, SKIN_TEMP_KIND, SYMPTOM_INDEX,
  SYMPTOM_KEY_BY_KIND, SYMPTOM_KIND, SYMPTOM_KIND_BY_KEY, TEST_RESULT, UCUM_VITALS_COMMON, VITAL_SIGN_PROFILES,
  VITAL_SIGNS, answerKey, answerNames, ccToKey, codeProblem, codingToKey, compareAnyConcept, compareCondition,
  compareMedication, compareSymptom, conceptKey, displayProblem, isBuiltinDisplayKey, isCodeableConcept,
  isCodedQuestion, isTextOnlyKey, labelProblem, systemProblem, textOnlyKey,
  type CodeableConcept, type CodedSeries, type Coding, type ConceptKey,
} from "./vocab.ts";

export * from "./vocab.ts";

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

/** Up to 10,000 days (~27 years): enough for multi-year menstrual tracking in one card. */
export const MAX_DAYS = LIMITS.maxDays;
export const MIN_DATE = "2000-01-01";
export const MAX_DATE = "2099-12-31";
/** Compatibility aliases for MIN_DATE / MAX_DATE. */
export const MIN_START = MIN_DATE;
export const MAX_START = MAX_DATE;
export const MIN_HISTORY_YEAR = "1900";
export const MAX_HISTORY_YEAR = "2150";
/** Bounds the work of any encoder or decoder. Far above real use: the heaviest sample has under 3,000 facts. */
export const MAX_FACTS = 20000;
export const SLEEP_MAX_MIN = 1440;
/** BBT bounds in natural degrees (at most 2 decimal places): a generous physiological range for a waking reading. */
export const BBT_RANGE: Record<Bbt["unit"], [number, number]> = { Cel: [34, 42], "[degF]": [93, 107.6] };
/** Wearable nightly temperature bounds in natural degrees (at most 2 decimal places), by kind and unit. */
export const SKIN_TEMP_RANGE: Record<SkinTempKind, Record<SkinTemp["unit"], [number, number]>> = {
  deviation: { Cel: [-5, 5], "[degF]": [-9, 9] },
  absolute: { Cel: [25, 40], "[degF]": [77, 104] },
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
  Answer, Base64UrlKey, Bbt, Bleeding, BuiltinInterval, CalendarDate, CodedInterval, ConditionEntry, ConditionKind, CustomBooleanSeries,
  CustomCodedSeries, CustomComponentsEntry, CustomComponentsSeries, CustomComponent, CustomComponentValue,
  CustomQuantitySeries, CustomSeries, CycleLog, DateTime, ExcludeReason, FhirDate, FhirDateTime, FhirInstant,
  Interval, IntervalKind, MedDose, MedEntry, MedicationKind, ObservationEntry, PatientInfo, Procedure, ProcedureKind,
  Question, ShlInput, SkinTemp, SkinTempKind, Source, SymptomKind, TempEntry, UnixEpochSeconds,
} from "./model.d.ts";
export type {
  Answer, Base64UrlKey, Bbt, Bleeding, BuiltinInterval, CalendarDate, CodeableConcept, Coded, CodedInterval, Coding, ConditionEntry,
  ConditionKind, ConditionStatus, CustomBooleanComponent, CustomBooleanSeries, CustomCodedComponent, CustomCodedSeries,
  CustomComponent, CustomComponentsEntry, CustomComponentsSeries, CustomComponentValue, CustomQuantityComponent,
  CustomQuantitySeries, CustomSeries, CycleLog, DateTime, Energy, ExcludeReason, FhirDate, FhirDateTime, FhirInstant,
  Interval, IntervalKind, MedDose, MedEntry, MedicationKind, MedStatus, Mood, Mucus, ObservationEntry, OvulationTest,
  PatientInfo, PeriodsStopped, PillLog, Procedure, ProcedureKind, Question, Sex, ShlInput, SkinTemp, SkinTempKind, Source,
  SymptomKind, TempEntry, TemperatureUnit, TestResult, UnixEpochSeconds, UsualCycleLength, YesNo,
} from "./model.d.ts";

/* ------------------------------------------------------------------ */
/* Exact decimals                                                      */
/* ------------------------------------------------------------------ */

/**
 * Parse a finite JS number into exact decimal parts `{ int, scale }` where
 * `n === int / 10^scale` with minimal `scale` (`0 <= scale <= maxDec`), or
 * `null` if `n` is non-finite, needs scientific notation, exceeds `maxDec`
 * decimal places, or exceeds safe integer precision.
 */
export function decimalParts(n: number, maxDec: number): { int: number; scale: number } | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  if (Object.is(n, -0)) return { int: 0, scale: 0 };
  const s = String(n);
  if (s.includes("e") || s.includes("E")) return null;
  const dot = s.indexOf(".");
  if (dot < 0) {
    const int = Number(s);
    return Number.isSafeInteger(int) ? { int, scale: 0 } : null;
  }
  let frac = s.slice(dot + 1);
  while (frac.endsWith("0")) frac = frac.slice(0, -1);
  if (frac.length > maxDec) return null;
  const scale = frac.length;
  const neg = s.startsWith("-");
  const whole = neg ? s.slice(1, dot) : s.slice(0, dot);
  const int = (neg ? -1 : 1) * Number(whole + frac);
  return Number.isSafeInteger(int) ? { int, scale } : null;
}

/** Exact integer hundredths for a number with at most 2 decimal places, or null. */
export function toHundredths(n: number): number | null {
  const p = decimalParts(n, 2);
  return p ? p.int * 10 ** (2 - p.scale) : null;
}

/** Exact natural decimal degrees from integer hundredths (e.g. 3652 → 36.52, -31 → -0.31). */
export function fromHundredths(h: number): number {
  const v = Number((h / 100).toFixed(2));
  return v === 0 ? 0 : v;
}

/** Exact natural decimal number from integer mantissa and decimal places (e.g. (325, 1) → 32.5). */
export function fromDecimalParts(int: number, scale: number): number {
  const v = Number((int / 10 ** scale).toFixed(scale));
  return v === 0 ? 0 : v;
}

/* ------------------------------------------------------------------ */
/* Dates, times, and instants                                          */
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
/** A valid CalendarDate: real Gregorian YYYY-MM-DD in 2000-01-01..2099-12-31. */
export function isCalendarDate(s: unknown): s is CalendarDate {
  return typeof s === "string" && isDate(s) && s >= MIN_DATE && s <= MAX_DATE;
}
/** A FHIR date of any precision: YYYY, YYYY-MM or YYYY-MM-DD. */
export function isPartialDate(s: unknown): s is string {
  return typeof s === "string" && (/^\d{4}$/.test(s) || (/^\d{4}-\d{2}$/.test(s) && isDate(s + "-01")) || isDate(s));
}
/** A FhirDate: YYYY, YYYY-MM or YYYY-MM-DD with year in 1900..2150. */
export function isFhirDate(s: unknown): s is FhirDate {
  return isPartialDate(s) && s.slice(0, 4) >= MIN_HISTORY_YEAR && s.slice(0, 4) <= MAX_HISTORY_YEAR;
}
/** Compatibility alias for isFhirDate. */
export const isHistoryDate = isFhirDate;
/** The last calendar day a partial date covers. */
export function lastDayOf(s: string): string {
  if (s.length >= 10) return s.slice(0, 10);
  if (s.length === 4) return `${s}-12-31`;
  const [y, m] = s.split("-").map(Number);
  return addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
}
/** The first calendar day a partial date covers. */
export const firstDayOf = (s: string) => (s.length >= 10 ? s.slice(0, 10) : s.length === 7 ? `${s}-01` : `${s}-01-01`);
export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

const TIME_TZ_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?(Z|[+-](0\d|1[0-4]):(00|15|30|45))$/;
/** Why `v` is not a time-with-offset suffix `HH:MM[:SS](Z|±HH:MM)`, or null. */
export function timeOffsetProblem(v: unknown): string | null {
  return typeof v === "string" && TIME_TZ_RE.test(v) && !v.endsWith("-00:00") ? null
    : `${JSON.stringify(v)} is not a time HH:MM or HH:MM:SS with Z or a quarter-hour UTC offset ±HH:MM (hours ≤ 14, minutes 00/15/30/45, not -00:00)`;
}
/** Canonical spelling of a valid time-with-offset suffix: Z → +00:00, ":00" seconds omitted. */
export function canonTimeOffset(v: string): string {
  const s = v.endsWith("Z") ? v.slice(0, -1) + "+00:00" : v;
  return s.length === 14 && s.slice(5, 8) === ":00" ? s.slice(0, 5) + s.slice(8) : s;
}

/** Extract the date part (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`) of a DateTime / FhirDateTime. */
export const datePart = (s: string): string => {
  const i = s.indexOf("T");
  return i < 0 ? s : s.slice(0, i);
};
/** Extract the time+offset part after `T` (or null when date-only). */
export const timePart = (s: string): string | null => {
  const i = s.indexOf("T");
  return i < 0 ? null : s.slice(i + 1);
};
/** Split a DateTime / FhirDateTime into `[datePart, timePart | null]`. */
export const splitDateTime = (s: string): [string, string | null] => {
  const i = s.indexOf("T");
  return i < 0 ? [s, null] : [s.slice(0, i), s.slice(i + 1)];
};

/** Why `v` is not a valid `CalendarDate`, or null. */
export function calendarDateProblem(v: unknown): string | null {
  if (typeof v !== "string" || !isDate(v)) return `${JSON.stringify(v)} is not a calendar date YYYY-MM-DD`;
  if (v < MIN_DATE || v > MAX_DATE) return `${v} is outside ${MIN_DATE}..${MAX_DATE}`;
  return null;
}

/** Why `v` is not a valid `DateTime` (2000-01-01..2099-12-31, optional time+offset), or null. */
export function dateTimeProblem(v: unknown): string | null {
  if (typeof v !== "string") return `${JSON.stringify(v)} is not a DateTime YYYY-MM-DD[THH:MM[:SS](Z|±HH:MM)]`;
  const i = v.indexOf("T");
  if (i < 0) return calendarDateProblem(v);
  if (i !== 10) return `${JSON.stringify(v)} is not a DateTime YYYY-MM-DD[THH:MM[:SS](Z|±HH:MM)]`;
  const dp = calendarDateProblem(v.slice(0, 10));
  if (dp) return `${JSON.stringify(v)}: ${dp}`;
  const tp = timeOffsetProblem(v.slice(11));
  if (tp) return `${JSON.stringify(v)}: ${tp}`;
  return null;
}

/** Why `v` is not a valid `FhirDate` (YYYY, YYYY-MM, or YYYY-MM-DD in 1900..2150), or null. */
export function fhirDateProblem(v: unknown, what = "date"): string | null {
  if (!isPartialDate(v)) return `${JSON.stringify(v)} is not a FHIR date (YYYY, YYYY-MM or YYYY-MM-DD)`;
  const y = v.slice(0, 4);
  if (y < MIN_HISTORY_YEAR || y > MAX_HISTORY_YEAR) return `${what} ${v} is outside ${MIN_HISTORY_YEAR}..${MAX_HISTORY_YEAR}`;
  return null;
}

/** Why `v` is not a valid `FhirDateTime` (FhirDate or YYYY-MM-DDTHH:MM[:SS](Z|±HH:MM) in 1900..2150), or null. */
export function fhirDateTimeProblem(v: unknown, what = "date"): string | null {
  if (typeof v !== "string") return `${JSON.stringify(v)} is not a FHIR dateTime (YYYY, YYYY-MM, YYYY-MM-DD or YYYY-MM-DDTHH:MM[:SS](Z|±HH:MM))`;
  const i = v.indexOf("T");
  if (i < 0) return fhirDateProblem(v, what);
  if (i !== 10) return `${JSON.stringify(v)}: a time of day is allowed only when date is a full YYYY-MM-DD`;
  const d = v.slice(0, 10);
  if (!isDate(d)) return `${JSON.stringify(v)}: ${d} is not a calendar date YYYY-MM-DD`;
  const y = d.slice(0, 4);
  if (y < MIN_HISTORY_YEAR || y > MAX_HISTORY_YEAR) return `${what} ${d} is outside ${MIN_HISTORY_YEAR}..${MAX_HISTORY_YEAR}`;
  const tp = timeOffsetProblem(v.slice(11));
  if (tp) return `${JSON.stringify(v)}: ${tp}`;
  return null;
}

/** Why `v` is not a valid `FhirInstant` (2000-01-01..2099-12-31 with time and Z or ±HH:MM), or null. */
export function instantProblem(v: unknown): string | null {
  if (typeof v !== "string" || v.length < 12 || v[10] !== "T") {
    return `${JSON.stringify(v)} is not a FHIR instant YYYY-MM-DDTHH:MM[:SS](Z|±HH:MM)`;
  }
  const d = v.slice(0, 10), t = v.slice(11);
  if (!isDate(d)) return `${JSON.stringify(v)}: ${d} is not a calendar date YYYY-MM-DD`;
  if (d < MIN_DATE || d > MAX_DATE) return `${JSON.stringify(v)}: ${d} is outside ${MIN_DATE}..${MAX_DATE}`;
  const tp = timeOffsetProblem(t);
  if (tp) return `${JSON.stringify(v)}: ${tp}`;
  return null;
}

/** Canonical spelling of a valid DateTime or FhirDateTime: Z → +00:00, drops ":00" seconds. */
export function canonDateTime(v: string): DateTime {
  const i = v.indexOf("T");
  return i < 0 ? v : `${v.slice(0, i)}T${canonTimeOffset(v.slice(i + 1))}`;
}
export const canonFhirDateTime = canonDateTime;
/** Canonical spelling of a valid FhirInstant: Z → +00:00, drops ":00" seconds. */
export const canonInstant = (v: string): FhirInstant => `${v.slice(0, 10)}T${canonTimeOffset(v.slice(11))}`;
/** FHIR dateTime / instant spelling: date-only stays as-is; timed always includes seconds and ±HH:MM (never Z). */
export function toFhirDateTime(v: string): string {
  const i = v.indexOf("T");
  if (i < 0) return v;
  const d = v.slice(0, i), t = canonTimeOffset(v.slice(i + 1));
  return `${d}T${t.length === 11 ? t.slice(0, 5) + ":00" : t.slice(0, 8)}${t.slice(-6)}`;
}
export const toFhirInstant = toFhirDateTime;

/** Seconds since midnight of a valid canonical time-with-offset suffix. */
export const timeSecs = (t: string) => +t.slice(0, 2) * 3600 + +t.slice(3, 5) * 60 + (t.length === 14 ? +t.slice(6, 8) : 0);
/** The UTC offset of a valid canonical time-with-offset suffix, in seconds. */
export const offsetSecs = (t: string) => { const o = t.slice(-6); return (o[0] === "-" ? -1 : 1) * (+o.slice(1, 3) * 3600 + +o.slice(4, 6) * 60); };

/** Canonical order of two canonical time suffixes (or null): untimed first, then instant ascending, then local time ascending. */
export function compareTime(ta: string | null, tb: string | null): number {
  if ((ta == null) !== (tb == null)) return ta == null ? -1 : 1;
  if (ta != null && tb != null) {
    return (timeSecs(ta) - offsetSecs(ta)) - (timeSecs(tb) - offsetSecs(tb)) || timeSecs(ta) - timeSecs(tb);
  }
  return 0;
}

/** Canonical order of two canonical DateTimes: calendar date ascending, then untimed before timed, then instant, then local time. */
export function compareDateTime(a: DateTime, b: DateTime): number {
  const da = datePart(a), db = datePart(b);
  if (da !== db) return da < db ? -1 : 1;
  return compareTime(timePart(a), timePart(b));
}

/* ------------------------------------------------------------------ */
/* Built-in concept bookkeeping                                        */
/* ------------------------------------------------------------------ */

void BUILTIN_CONCEPTS; void BUILTIN_DISPLAY_KEYS; void BUILTIN_CONDITIONS; void BUILTIN_MEDICATIONS; void BUILTIN_SYMPTOMS;
void CONDITION_INDEX; void MEDICATION_INDEX; void SYMPTOM_INDEX; void FLOW_VALUE; void EXCLUDED_COMP; void EXCLUDE_REASON_COMP; void VITAL_SIGNS;

const isLevelName = (series: CodedSeries, v: unknown): v is string => typeof v === "string" && (LEVEL_NAMES[series] as readonly string[]).includes(v);
const isCodedOnlyCC = (v: unknown): v is { coding: [Coding] } =>
  isCodeableConcept(v) && "coding" in v && Array.isArray(v.coding) && v.coding.length === 1 && (v as any).text == null;

const foldBleeding = (v: Bleeding | CodeableConcept): Bleeding | CodeableConcept => {
  if (typeof v === "string" || !isCodedOnlyCC(v)) return v;
  return FLOW_BY_KEY.get(codingToKey(v.coding[0])) ?? v;
};
const foldSymptom = (v: SymptomKind | CodeableConcept): SymptomKind | CodeableConcept => {
  if (typeof v === "string" || !isCodedOnlyCC(v)) return v;
  return SYMPTOM_KIND_BY_KEY.get(codingToKey(v.coding[0])) ?? v;
};
const foldMedication = (v: MedicationKind | CodeableConcept): MedicationKind | CodeableConcept => {
  if (typeof v === "string" || !isCodedOnlyCC(v)) return v;
  return MEDICATION_KIND_BY_KEY.get(codingToKey(v.coding[0])) ?? v;
};
const foldCondition = (v: ConditionKind | CodeableConcept): ConditionKind | CodeableConcept => {
  if (typeof v === "string" || !isCodedOnlyCC(v)) return v;
  return CONDITION_KIND_BY_KEY.get(codingToKey(v.coding[0])) ?? v;
};
const foldLevel = (series: CodedSeries, v: string | CodeableConcept): string | CodeableConcept => {
  if (typeof v === "string" || !isCodedOnlyCC(v)) return v;
  const k = codingToKey(v.coding[0]);
  const i = (LEVELS[series] as readonly string[]).indexOf(k);
  return i >= 0 ? LEVEL_NAMES[series][i] : v;
};
const intervalKindOf = (code: CodeableConcept, value: CodeableConcept): IntervalKind | undefined => {
  if (!isCodedOnlyCC(code) || !isCodedOnlyCC(value)) return undefined;
  const ck = codingToKey(code.coding[0]), vk = codingToKey(value.coding[0]);
  return INTERVAL_KIND.find((k) => INTERVAL_CODE[k].code === ck && INTERVAL_CODE[k].value === vk);
};
const procedureKindOf = (code: CodeableConcept): ProcedureKind | undefined => {
  if (!isCodedOnlyCC(code)) return undefined;
  const ck = codingToKey(code.coding[0]);
  return PROCEDURE.find((k) => PROCEDURE_CODE[k] === ck);
};
const foldExcludeReason = (r: ExcludeReason | CodeableConcept): ExcludeReason | CodeableConcept => {
  if (typeof r === "string" || !isCodedOnlyCC(r)) return r;
  return EXCLUDE_REASON_BY_KEY.get(codingToKey(r.coding[0])) ?? r;
};
const foldAnswer = (q: Question, v: string | number | CodeableConcept): string | number | CodeableConcept => {
  if (!isCodedQuestion(q) || !isCodedOnlyCC(v)) return v;
  const k = codingToKey(v.coding[0]);
  return answerNames(q).find((a) => answerKey(q, a) === k) ?? v;
};

const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Visit every CodeableConcept object anywhere in a CycleLog. */
function visitCodeableConcepts(m: CycleLog, fn: (cc: CodeableConcept) => void): void {
  const visit = (c: unknown) => { if (isCodeableConcept(c)) fn(c); };
  for (const e of Array.isArray(m.bleeding) ? m.bleeding : []) if (isObj(e)) visit(e.value);
  for (const e of Array.isArray(m.symptoms) ? m.symptoms : []) if (isObj(e)) visit(e.value);
  for (const e of Array.isArray(m.medications) ? m.medications : []) if (isObj(e)) visit(e.code);
  for (const t of [m.bbt, m.skinTemp]) {
    if (isObj(t) && Array.isArray(t.entries)) {
      for (const e of t.entries) if (isObj(e) && e.excluded === true) visit(e.excludeReason);
    }
  }
  for (const s of CODED_SERIES) {
    const arr = (m as any)[s];
    if (Array.isArray(arr)) for (const e of arr) if (isObj(e)) visit(e.value);
  }
  for (const iv of Array.isArray(m.intervals) ? m.intervals : []) {
    if (isObj(iv) && "code" in iv) { visit(iv.code); visit(iv.value); }
  }
  for (const p of Array.isArray(m.procedures) ? m.procedures : []) {
    if (isObj(p)) visit(p.code);
  }
  for (const c of Array.isArray(m.conditions) ? m.conditions : []) {
    if (isObj(c)) visit(c.code);
  }
  for (const a of Array.isArray(m.answers) ? m.answers : []) {
    if (isObj(a)) visit(a.value);
  }
  for (const c of Array.isArray(m.custom) ? m.custom : []) {
    if (!isObj(c)) continue;
    visit(c.code);
    if (c.valueType === "coded" && Array.isArray(c.entries)) {
      for (const e of c.entries) if (isObj(e)) visit(e.value);
    } else if (c.valueType === "components") {
      if (Array.isArray(c.components)) for (const k of c.components) if (isObj(k)) visit(k.code);
      if (Array.isArray(c.entries)) {
        for (const e of c.entries) {
          if (isObj(e) && Array.isArray(e.components)) {
            for (const cv of e.components) if (isObj(cv)) { visit(cv.code); visit(cv.value); }
          }
        }
      }
    }
  }
}

/** All non-built-in concepts the model mentions (escape coded concepts, text-only concepts, custom codes and values). */
export function mentionedEscapes(m: CycleLog): Set<ConceptKey> {
  const out = new Set<ConceptKey>();
  visitCodeableConcepts(m, (cc) => {
    const k = ccToKey(cc);
    if (!isBuiltinDisplayKey(k)) out.add(k);
  });
  return out;
}

/** Maps from non-built-in coded concept key to its display text and CodeableConcept.text across the model. */
export function collectEscapeTexts(m: CycleLog): { displays: Map<ConceptKey, string>; texts: Map<ConceptKey, string> } {
  const displays = new Map<ConceptKey, string>();
  const texts = new Map<ConceptKey, string>();
  visitCodeableConcepts(m, (cc) => {
    if (!("coding" in cc) || !cc.coding) return;
    const c = cc.coding[0];
    const k = codingToKey(c);
    if (isBuiltinDisplayKey(k)) return;
    if (c.display != null && !displays.has(k)) displays.set(k, c.display);
    if (cc.text != null && !texts.has(k)) texts.set(k, cc.text);
  });
  return { displays, texts };
}

/** Map from non-built-in coded concept key to its display text across the model. */
export function collectDisplays(m: CycleLog): Map<ConceptKey, string> {
  return collectEscapeTexts(m).displays;
}

/* ------------------------------------------------------------------ */
/* Series traversal and span                                           */
/* ------------------------------------------------------------------ */

/** Built-in per-day series in canonical order (the codec's order for entries and times). */
export const PER_DAY_SERIES = ["bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest",
  "sex", "mood", "energy", "sleep", "pill", "medications"] as const;

export interface SeriesEntries {
  name: string;
  entries: { date: DateTime; [key: string]: any }[];
}

/** Every per-day series of a model: name (a custom series: its canonical key) and its entries array. */
export function perDaySeries(m: CycleLog): SeriesEntries[] {
  const out: SeriesEntries[] = [];
  for (const k of PER_DAY_SERIES) {
    const raw = k === "bbt" || k === "skinTemp" ? (m as any)?.[k]?.entries : (m as any)?.[k];
    out.push({ name: k, entries: Array.isArray(raw) ? raw : [] });
  }
  for (const c of Array.isArray(m?.custom) ? m.custom : []) {
    if (isObj(c)) {
      const name = isCodeableConcept(c.code) ? ccToKey(c.code) : String(c.code ?? "");
      out.push({ name, entries: Array.isArray(c.entries) ? c.entries : [] });
    }
  }
  return out;
}

/**
 * Span across all recorded dated facts on the daily timeline (daily series,
 * intervals, and answers), or null if there are none.
 */
export function datedSpan(m: CycleLog): { start: string; end: string; days: number } | null {
  let min: string | null = null;
  let max: string | null = null;
  const seen = (d: unknown) => {
    if (typeof d !== "string") return;
    const cal = datePart(d);
    if (!isDate(cal)) return;
    if (min === null || cal < min) min = cal;
    if (max === null || cal > max) max = cal;
  };
  for (const sr of perDaySeries(m)) {
    for (const e of sr.entries) {
      if (isObj(e)) seen(e.date);
    }
  }
  for (const iv of Array.isArray(m?.intervals) ? m.intervals : []) {
    if (isObj(iv)) { seen(iv.start); seen(iv.end); }
  }
  for (const a of Array.isArray(m?.answers) ? m.answers : []) {
    if (isObj(a)) seen(a.date);
  }
  if (min === null || max === null) return null;
  return { start: min, end: max, days: dayDiff(min, max) + 1 };
}

/* ------------------------------------------------------------------ */
/* Comparators                                                         */
/* ------------------------------------------------------------------ */

const strCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const MED_STATUS_ORDER = (s: string) => MED_STATUS.indexOf(s as any);

function cmpDose(a: MedDose | null | undefined, b: MedDose | null | undefined): number {
  if ((a == null) !== (b == null)) return a == null ? -1 : 1;
  if (!a || !b) return 0;
  if (a.unit !== b.unit) return a.unit < b.unit ? -1 : 1;
  return a.value - b.value;
}

const symptomKey = (v: SymptomKind | CodeableConcept): ConceptKey =>
  typeof v === "string" ? SYMPTOM_KEY_BY_KIND[v] : ccToKey(v);
const medicationKey = (v: MedicationKind | CodeableConcept): ConceptKey =>
  typeof v === "string" ? MEDICATION_KEY_BY_KIND[v] : ccToKey(v);
const conditionKey = (v: ConditionKind | CodeableConcept): ConceptKey =>
  typeof v === "string" ? CONDITION_KEY_BY_KIND[v] : ccToKey(v);

const bleedingCmp = (a: Bleeding | CodeableConcept, b: Bleeding | CodeableConcept): number => {
  const ia = typeof a === "string" ? (BLEEDING as readonly string[]).indexOf(a) : -1;
  const ib = typeof b === "string" ? (BLEEDING as readonly string[]).indexOf(b) : -1;
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(ccToKey(a as CodeableConcept), ccToKey(b as CodeableConcept));
};

const codedCmp = (s: CodedSeries) => (a: string | CodeableConcept, b: string | CodeableConcept): number => {
  const ia = typeof a === "string" ? (LEVEL_NAMES[s] as readonly string[]).indexOf(a) : -1;
  const ib = typeof b === "string" ? (LEVEL_NAMES[s] as readonly string[]).indexOf(b) : -1;
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(ccToKey(a as CodeableConcept), ccToKey(b as CodeableConcept));
};

function compareExcludeReason(a: ExcludeReason | CodeableConcept | undefined, b: ExcludeReason | CodeableConcept | undefined): number {
  if ((a == null) !== (b == null)) return a == null ? -1 : 1;
  if (a == null || b == null) return 0;
  const ia = typeof a === "string" ? (EXCLUDE_REASON as readonly string[]).indexOf(a) : -1;
  const ib = typeof b === "string" ? (EXCLUDE_REASON as readonly string[]).indexOf(b) : -1;
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(ccToKey(a as CodeableConcept), ccToKey(b as CodeableConcept));
}

function compareProcCode(a: ProcedureKind | CodeableConcept, b: ProcedureKind | CodeableConcept): number {
  const ia = typeof a === "string" ? (PROCEDURE as readonly string[]).indexOf(a) : -1;
  const ib = typeof b === "string" ? (PROCEDURE as readonly string[]).indexOf(b) : -1;
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(ccToKey(a as CodeableConcept), ccToKey(b as CodeableConcept));
}

function compareAnswer(a: Answer, b: Answer): number {
  const dt = strCmp(datePart(a.date), datePart(b.date));
  if (dt) return dt;
  const q = QUESTION_NAMES.indexOf(a.question) - QUESTION_NAMES.indexOf(b.question);
  if (q) return q;
  const t = compareTime(timePart(a.date), timePart(b.date));
  if (t) return t;
  if (typeof a.value === "number" && typeof b.value === "number") return a.value - b.value;
  const names = answerNames(a.question) as readonly string[];
  const ia = typeof a.value === "string" ? names.indexOf(a.value) : -1;
  const ib = typeof b.value === "string" ? names.indexOf(b.value) : -1;
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  return compareAnyConcept(ccToKey(a.value as CodeableConcept), ccToKey(b.value as CodeableConcept));
}

function compareComponentEntries(colKeys: ConceptKey[]) {
  return (a: CustomComponentsEntry, b: CustomComponentsEntry): number => {
    const dt = compareDateTime(a.date, b.date);
    if (dt) return dt;
    const ma = new Map(a.components.map((cv) => [ccToKey(cv.code), cv.value]));
    const mb = new Map(b.components.map((cv) => [ccToKey(cv.code), cv.value]));
    for (const k of colKeys) {
      const x = ma.get(k), y = mb.get(k);
      if (x === y) continue;
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      const c = typeof x === "boolean" ? Number(x) - Number(y)
        : typeof x === "number" ? x - (y as number)
        : compareAnyConcept(ccToKey(x as CodeableConcept), ccToKey(y as CodeableConcept));
      if (c) return c;
    }
    return 0;
  };
}

/* ------------------------------------------------------------------ */
/* Construction and normalization                                      */
/* ------------------------------------------------------------------ */

export function emptyModel(): CycleLog {
  return {};
}

/**
 * Canonical form. Assumes validate() reports no errors.
 * - Omits all absent, null, or empty optional top-level fields (`reduced: false`,
 *   empty `patient: {}`, empty arrays, empty `bbt`/`skinTemp`/custom series).
 * - Canonicalizes all `DateTime`/`FhirDateTime`/`FhirInstant` values (`Z` → `+00:00`,
 *   `":00"` seconds omitted) and `-0` → `0`.
 * - Folds `CodeableConcept` values (without `text`) that match built-in keywords
 *   (`symptoms`, `medications`, `conditions`, `mucus`, `ovulationTest`,
 *   `progesteroneTest`, `pregnancyTest`, `sex`, `mood`, `energy`, `TempEntry.excludeReason`,
 *   `Interval`, `Procedure.code`, coded `Answer.value`).
 * - Strips `display` on built-in concepts; propagates `display` and `text` across
 *   all occurrences of each non-built-in coded `(system, code)`.
 * - Sorts every array canonically and merges overlapping/touching intervals of the same state.
 */
export function normalize(m: CycleLog): CycleLog {
  const noNegZero = (v: any) => (v === 0 ? 0 : v);
  const copyCC = (cc: CodeableConcept): CodeableConcept => {
    if ("coding" in cc && Array.isArray(cc.coding) && cc.coding.length === 1) {
      const c = cc.coding[0];
      const coding: [Coding] = [c.display != null ? { system: c.system, code: c.code, display: c.display } : { system: c.system, code: c.code }];
      return cc.text != null ? { coding, text: cc.text } : { coding };
    }
    return { text: (cc as { text: string }).text };
  };

  const out: CycleLog = {};

  // patient
  const p = m.patient;
  if (p && (p.family || p.given?.length || p.birthDate)) {
    out.patient = {
      ...(p.family ? { family: p.family } : {}),
      ...(p.given?.length ? { given: [...p.given] } : {}),
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
    };
  }
  // source
  if (m.source) {
    out.source = { name: m.source.name, ...(m.source.version != null ? { version: m.source.version } : {}) };
  }
  // exportedAt
  if (m.exportedAt != null) out.exportedAt = canonInstant(m.exportedAt);
  // reduced
  if (m.reduced === true) out.reduced = true;

  // conditions
  if (m.conditions?.length) {
    out.conditions = m.conditions.map((c): ConditionEntry => {
      const f = foldCondition(c.code);
      return {
        code: typeof f === "string" ? f : copyCC(f),
        ...(c.status != null ? { status: c.status } : {}),
        ...(c.onset != null ? { onset: c.onset } : {}),
      };
    }).sort((a, b) =>
      compareCondition(conditionKey(a.code), conditionKey(b.code))
      || (a.status == null ? -1 : CONDITION_STATUS.indexOf(a.status)) - (b.status == null ? -1 : CONDITION_STATUS.indexOf(b.status))
      || (a.onset == null ? (b.onset == null ? 0 : -1) : b.onset == null ? 1 : strCmp(a.onset, b.onset)),
    );
  }

  // generic ObservationEntry<T>[] helper
  const normObs = <T>(
    arr: ObservationEntry<T>[] | null | undefined,
    cmp: (a: T, b: T) => number,
    mapVal: (v: T) => T = (v) => v,
  ): ObservationEntry<T>[] | undefined => {
    if (!arr?.length) return undefined;
    return arr
      .map((e): ObservationEntry<T> => ({ date: canonDateTime(e.date), value: noNegZero(mapVal(e.value)) }))
      .sort((a, b) => compareDateTime(a.date, b.date) || cmp(a.value, b.value));
  };
  const num = (x: number, y: number) => x - y;
  const idx = (t: readonly string[]) => (x: string, y: string) => t.indexOf(x) - t.indexOf(y);

  const bleeding = normObs(
    m.bleeding,
    bleedingCmp,
    (v) => {
      const f = foldBleeding(v);
      return typeof f === "string" ? f : copyCC(f);
    },
  );
  if (bleeding) out.bleeding = bleeding;
  const volume = normObs(m.volume, num);
  if (volume) out.volume = volume;
  const pain = normObs(m.pain, num);
  if (pain) out.pain = pain;
  const symptoms = normObs(
    m.symptoms,
    (a, b) => compareSymptom(symptomKey(a), symptomKey(b)),
    (v) => {
      const f = foldSymptom(v);
      return typeof f === "string" ? f : copyCC(f);
    },
  );
  if (symptoms) out.symptoms = symptoms;

  // bbt & skinTemp
  const normTempEntries = (entries: TempEntry[] | null | undefined): TempEntry[] => {
    if (!entries?.length) return [];
    return entries.map((e): TempEntry => {
      const o: TempEntry = { date: canonDateTime(e.date), value: noNegZero(e.value) };
      if (e.excluded === true) {
        o.excluded = true;
        if (e.excludeReason != null) {
          const r = foldExcludeReason(e.excludeReason);
          o.excludeReason = typeof r === "string" ? r : copyCC(r);
        }
      }
      return o;
    }).sort((a, b) =>
      compareDateTime(a.date, b.date)
      || a.value - b.value
      || Number(a.excluded === true) - Number(b.excluded === true)
      || compareExcludeReason(a.excludeReason, b.excludeReason),
    );
  };
  if (m.bbt) {
    const entries = normTempEntries(m.bbt.entries);
    if (entries.length) out.bbt = { unit: m.bbt.unit, entries };
  }
  if (m.skinTemp) {
    const entries = normTempEntries(m.skinTemp.entries);
    if (entries.length) out.skinTemp = { kind: m.skinTemp.kind, unit: m.skinTemp.unit, entries };
  }

  // coded series
  for (const s of CODED_SERIES) {
    const res = normObs<any>(
      (m as any)[s],
      codedCmp(s),
      (v: string | CodeableConcept) => {
        const f = foldLevel(s, v);
        return typeof f === "string" ? f : copyCC(f);
      },
    );
    if (res) (out as any)[s] = res;
  }

  const sleep = normObs(m.sleep, num);
  if (sleep) out.sleep = sleep;
  const pill = normObs(m.pill, idx(PILL_LOG));
  if (pill) out.pill = pill;

  // medications
  if (m.medications?.length) {
    out.medications = m.medications.map((e): MedEntry => {
      const f = foldMedication(e.code);
      return {
        date: canonDateTime(e.date),
        code: typeof f === "string" ? f : copyCC(f),
        status: e.status,
        ...(e.dose != null ? { dose: { value: noNegZero(e.dose.value), unit: e.dose.unit } } : {}),
      };
    }).sort((a, b) =>
      compareDateTime(a.date, b.date)
      || compareMedication(medicationKey(a.code), medicationKey(b.code))
      || MED_STATUS_ORDER(a.status) - MED_STATUS_ORDER(b.status)
      || cmpDose(a.dose, b.dose),
    );
  }

  // intervals
  if (m.intervals?.length) {
    const kIdx = (x: Interval) => ("kind" in x ? INTERVAL_KIND.indexOf(x.kind) : INTERVAL_KIND.length);
    const sorted = m.intervals.map((x): Interval => {
      if ("kind" in x) return { kind: x.kind, start: x.start, end: x.end };
      const kind = intervalKindOf(x.code, x.value);
      return kind ? { kind, start: x.start, end: x.end } : { code: copyCC(x.code), value: copyCC(x.value), start: x.start, end: x.end };
    }).sort((a, b) =>
      strCmp(a.start, b.start)
      || kIdx(a) - kIdx(b)
      || ("code" in a && "code" in b ? compareAnyConcept(ccToKey(a.code), ccToKey(b.code)) || compareAnyConcept(ccToKey(a.value), ccToKey(b.value)) : 0)
      || strCmp(a.end, b.end),
    );
    const ivSame = (a: Interval, b: Interval) =>
      ("kind" in a ? "kind" in b && a.kind === b.kind : "code" in b && ccToKey(a.code) === ccToKey(b.code) && ccToKey(a.value) === ccToKey(b.value));
    const merged = sorted.reduce((acc: Interval[], x) => {
      const prev = acc.find((y) => ivSame(y, x) && x.start <= addDays(y.end, 1));
      if (prev) { if (x.end > prev.end) prev.end = x.end; } else acc.push("kind" in x ? { ...x } : { code: copyCC(x.code), value: copyCC(x.value), start: x.start, end: x.end });
      return acc;
    }, []);
    if (merged.length) out.intervals = merged;
  }

  // procedures
  if (m.procedures?.length) {
    out.procedures = m.procedures.map((x): Procedure => {
      const date = canonFhirDateTime(x.date);
      if (typeof x.code === "string") return { date, code: x.code };
      const kind = procedureKindOf(x.code);
      return { date, code: kind ?? copyCC(x.code) };
    }).sort((a, b) =>
      strCmp(datePart(a.date), datePart(b.date))
      || compareProcCode(a.code, b.code)
      || compareTime(timePart(a.date), timePart(b.date)),
    );
  }

  // answers
  if (m.answers?.length) {
    out.answers = m.answers.map((a): Answer => {
      const v = foldAnswer(a.question, a.value);
      return {
        date: canonDateTime(a.date),
        question: a.question,
        value: typeof v === "object" && v !== null ? copyCC(v) : noNegZero(v),
      };
    }).sort(compareAnswer);
  }

  // custom
  if (m.custom?.length) {
    const custom = m.custom.map((c): CustomSeries | null => {
      if (c.valueType === "boolean") {
        const entries = normObs(c.entries, (x, y) => Number(x) - Number(y));
        return entries ? { code: copyCC(c.code), valueType: "boolean", entries } : null;
      }
      if (c.valueType === "coded") {
        const entries = normObs(c.entries, (x, y) => compareAnyConcept(ccToKey(x), ccToKey(y)), copyCC);
        return entries ? { code: copyCC(c.code), valueType: "coded", entries } : null;
      }
      if (c.valueType === "quantity") {
        const entries = normObs(c.entries, num);
        return entries ? { code: copyCC(c.code), valueType: "quantity", unit: c.unit, entries } : null;
      }
      // components
      if (!c.entries?.length) return null;
      const usedKeys = new Set<ConceptKey>();
      for (const e of c.entries) for (const cv of e.components) usedKeys.add(ccToKey(cv.code));
      const cols: CustomComponent[] = c.components
        .filter((k) => usedKeys.has(ccToKey(k.code)))
        .map((k): CustomComponent =>
          k.valueType === "quantity" ? { code: copyCC(k.code), valueType: "quantity", unit: k.unit } : { code: copyCC(k.code), valueType: k.valueType },
        )
        .sort((a, b) => compareAnyConcept(ccToKey(a.code), ccToKey(b.code)));
      if (!cols.length) return null;
      const colKeys = cols.map((k) => ccToKey(k.code));
      const entries: CustomComponentsEntry[] = c.entries
        .map((e): CustomComponentsEntry => ({
          date: canonDateTime(e.date),
          components: e.components
            .map((cv): CustomComponentValue => ({
              code: copyCC(cv.code),
              value: isCodeableConcept(cv.value) ? copyCC(cv.value) : noNegZero(cv.value),
            }))
            .sort((a, b) => compareAnyConcept(ccToKey(a.code), ccToKey(b.code))),
        }))
        .filter((e) => e.components.length > 0)
        .sort(compareComponentEntries(colKeys));
      if (!entries.length) return null;
      return { code: copyCC(c.code), valueType: "components", components: cols, entries };
    }).filter((c): c is CustomSeries => c != null).sort((a, b) => compareAnyConcept(ccToKey(a.code), ccToKey(b.code)));
    if (custom.length) out.custom = custom;
  }

  // Pass 2: strip displays on built-in concepts; propagate display & text across non-built-in coded concepts
  const { displays, texts } = collectEscapeTexts(out);
  visitCodeableConcepts(out, (cc) => {
    if (!("coding" in cc) || !cc.coding) return;
    const c = cc.coding[0];
    const k = codingToKey(c);
    if (isBuiltinDisplayKey(k)) {
      delete c.display;
      delete (cc as any).text;
    } else {
      const d = displays.get(k);
      if (d != null) c.display = d; else delete c.display;
      const t = texts.get(k);
      if (t != null) (cc as any).text = t; else delete (cc as any).text;
    }
  });

  if (m.shlink != null) {
    const shl = m.shlink;
    out.shlink = {
      url: shl.url,
      key: shl.key,
      ...(shl.exp != null ? { exp: noNegZero(shl.exp) } : {}),
      ...(shl.flag != null ? { flag: shl.flag } : {}),
      ...(shl.label != null ? { label: shl.label } : {}),
    };
  }

  return out;
}

/** True when a normalized model carries any clinical tracking field (i.e. anything other than `shlink`). */
export function hasClinicalContent(m: CycleLog): boolean {
  const n = normalize(m);
  return Object.keys(n).some((k) => k !== "shlink");
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export interface Problem { level: "error" | "warning"; path: string; message: string; date?: string }

/** Integers as the model allows them: safe integers (|v| < 2^53). -0 is reported separately. */
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const UNIT_RE = /^[\x21-\x7e]+$/;

/**
 * Every problem that makes the model unrepresentable (errors) or non-conformant
 * (warnings), with the field path, and for dated data the calendar date.
 */
export function validate(m: CycleLog): Problem[] {
  try {
    return validateUnsafe(m);
  } catch (e) {
    // Safety net only: validate is written to return problems for every input, and a fuzz test checks that this never fires.
    return [{ level: "error", path: "", message: `internal: validate failed on this input (${String(e)})` }];
  }
}

/** Fields the root CycleLog object may carry. Anything else is reported, never dropped silently. */
export const MODEL_FIELDS = [
  "patient", "source", "exportedAt", "reduced", "conditions",
  "bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp",
  "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest",
  "sex", "mood", "energy", "sleep", "pill", "medications",
  "intervals", "procedures", "answers", "custom", "shlink",
] as const;

function validateUnsafe(m: CycleLog): Problem[] {
  const out: Problem[] = [];
  const err = (path: string, message: string, date?: string) =>
    out.push({ level: "error", path, message: date == null ? message : `${message} (${date})`, ...(date == null ? {} : { date }) });
  const fields = (o: Record<string, unknown>, path: string, allowed: readonly string[], date?: string) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) err(path ? `${path}.${k}` : k, `unknown field "${k}" (allowed: ${allowed.join(", ")})`, date);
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

  // Track non-built-in escape displays, coded texts, and text-only concepts across the card
  const seenDisplays = new Map<ConceptKey, string>();
  const seenTexts = new Map<ConceptKey, string>();
  const seenTextOnly = new Set<string>();

  /** Validate a CodeableConcept object at `path`; returns its canonical key if valid, else null. */
  const checkCodeableConcept = (v: unknown, path: string, date?: string): ConceptKey | null => {
    if (!isObj(v)) { err(path, "must be a CodeableConcept {coding: [Coding], text?} or {text}", date); return null; }
    fields(v, path, ["coding", "text"], date);
    const hasCoding = v.coding != null;
    const hasText = v.text != null;
    if (!hasCoding && !hasText) {
      err(path, "CodeableConcept must have coding and/or text", date);
      return null;
    }
    let tp: string | null = null;
    if (hasText) {
      tp = labelProblem(v.text);
      if (tp) err(`${path}.text`, `text ${tp}`, date);
    }
    if (!hasCoding) {
      if (tp) return null;
      seenTextOnly.add(v.text);
      return textOnlyKey(v.text);
    }
    if (!Array.isArray(v.coding) || v.coding.length !== 1) {
      err(`${path}.coding`, "coding must be a 1-element array [Coding]", date);
      return null;
    }
    const c = v.coding[0];
    const cp0 = `${path}.coding[0]`;
    if (!isObj(c)) { err(cp0, "must be a Coding {system, code, display?}", date); return null; }
    fields(c, cp0, ["system", "code", "display"], date);
    const sp = systemProblem(c.system);
    if (sp) err(`${cp0}.system`, sp, date);
    const cp = typeof c.system === "string" && !sp ? codeProblem(c.system, c.code) : (typeof c.code !== "string" || !c.code ? "code must be a non-empty string" : null);
    if (cp) err(`${cp0}.code`, cp, date);
    let dp: string | null = null;
    if (c.display != null) {
      dp = displayProblem(c.display);
      if (dp) err(`${cp0}.display`, `display ${dp}`, date);
    }
    if (sp || cp) return null;
    const k = codingToKey(c as Coding);
    if (isBuiltinDisplayKey(k)) {
      if (hasText) err(`${path}.text`, `text is not allowed on built-in concept ${k}`, date);
    } else {
      if (c.display != null && !dp) {
        const prev = seenDisplays.get(k);
        if (prev != null && prev !== c.display) {
          err(`${cp0}.display`, `display ${JSON.stringify(c.display)} conflicts with ${JSON.stringify(prev)} for ${c.system}|${c.code}`, date);
        } else {
          seenDisplays.set(k, c.display);
        }
      }
      if (hasText && !tp) {
        const prev = seenTexts.get(k);
        if (prev != null && prev !== v.text) {
          err(`${path}.text`, `text ${JSON.stringify(v.text)} conflicts with ${JSON.stringify(prev)} for ${c.system}|${c.code}`, date);
        } else {
          seenTexts.set(k, v.text);
        }
      }
    }
    return k;
  };

  // patient
  if (m.patient != null) {
    const p = m.patient as any;
    if (!isObj(p)) err("patient", "must be an object {family?, given?, birthDate?}");
    else {
      for (const k of Object.keys(p)) if (!["family", "given", "birthDate"].includes(k)) err(`patient.${k}`, "is not carried; the card holds only family, given names and birth date");
      const nameOk = (v: unknown, path: string) => {
        const pl = labelProblem(v);
        if (pl) err(path, `name ${pl}`);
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
        const bd = fhirDateProblem(p.birthDate, "birthDate");
        if (bd) err("patient.birthDate", bd);
      }
    }
  }

  // source
  if (m.source != null) {
    if (!isObj(m.source)) err("source", "must be an object {name, version?}");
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

  // exportedAt & reduced
  if (m.exportedAt != null) {
    const ip = instantProblem(m.exportedAt);
    if (ip) err("exportedAt", ip);
  }
  if (m.reduced != null && typeof m.reduced !== "boolean") err("reduced", `${JSON.stringify(m.reduced)} is not true or false`);

  const arr = (name: string, a: unknown): any[] | null => {
    if (a == null) return null;
    if (!Array.isArray(a)) { err(name, "must be an array"); return null; }
    return a;
  };
  const reqArr = (name: string, a: unknown): any[] | null => {
    if (!Array.isArray(a)) { err(name, "must be an array"); return null; }
    return a;
  };

  /** Validate a flat ObservationEntry<T>[] array. */
  const checkObsSeries = (name: string, a: unknown, checkVal: (v: unknown, vp: string, date?: string) => void, required = false) => {
    const list = required ? reqArr(name, a) : arr(name, a);
    if (!list) return;
    list.forEach((e, i) => {
      const ep = `${name}[${i}]`;
      if (!isObj(e)) return err(ep, "must be {date, value}");
      fields(e, ep, ["date", "value"]);
      const dp = dateTimeProblem(e.date);
      const cal = !dp ? datePart(e.date) : undefined;
      if (dp) err(`${ep}.date`, dp);
      if (e.value === undefined || e.value === null) return err(`${ep}.value`, "is required", cal);
      checkVal(e.value, `${ep}.value`, cal);
    });
  };

  const enumCheck = (vals: readonly string[]) => (v: unknown, vp: string, date?: string) => {
    if (typeof v !== "string" || !vals.includes(v)) err(vp, `${JSON.stringify(v)} is not one of ${vals.join(", ")}`, date);
  };
  const keywordOrCC = (label: string, vals: readonly string[]) => (v: unknown, vp: string, date?: string) => {
    if (typeof v === "string") {
      if (!vals.includes(v)) err(vp, `${JSON.stringify(v)} is not a ${label} (${vals.join(", ")}); use a CodeableConcept for escapes`, date);
    } else if (isObj(v)) {
      checkCodeableConcept(v, vp, date);
    } else {
      err(vp, `${JSON.stringify(v)} must be a ${label} or a CodeableConcept`, date);
    }
  };
  const codedCheck = (series: CodedSeries) => (v: unknown, vp: string, date?: string) => {
    if (typeof v === "string") {
      if (!isLevelName(series, v)) err(vp, `${JSON.stringify(v)} is not a level (${LEVEL_NAMES[series].join(", ")}); use a CodeableConcept for escapes`, date);
    } else if (isObj(v)) {
      checkCodeableConcept(v, vp, date);
    } else {
      err(vp, `${JSON.stringify(v)} must be a level name (${LEVEL_NAMES[series].join(", ")}) or a CodeableConcept`, date);
    }
  };

  checkObsSeries("bleeding", m.bleeding, keywordOrCC("Bleeding", BLEEDING));
  checkObsSeries("volume", m.volume, (v, vp, d) => {
    if (!isInt(v) || v < 0 || v > VOLUME_MAX_ML) err(vp, `${JSON.stringify(v)} is not a whole number of mL in 0..${VOLUME_MAX_ML}`, d);
  });
  checkObsSeries("pain", m.pain, (v, vp, d) => {
    if (!isInt(v) || v < 0 || v > 10) err(vp, `${JSON.stringify(v)} is not an integer 0..10 (LOINC 72514-3 is a 0-10 scale; use a custom quantity series for other scales)`, d);
  });
  checkObsSeries("symptoms", m.symptoms, keywordOrCC("SymptomKind", SYMPTOM_KIND));
  for (const s of CODED_SERIES) checkObsSeries(s, (m as any)[s], codedCheck(s));
  checkObsSeries("sleep", m.sleep, (v, vp, d) => {
    if (!isInt(v) || v < 0 || v > SLEEP_MAX_MIN) err(vp, `${JSON.stringify(v)} is not an integer number of minutes 0..${SLEEP_MAX_MIN}`, d);
  });
  checkObsSeries("pill", m.pill, enumCheck(PILL_LOG));

  // medications
  const meds = arr("medications", m.medications) ?? [];
  const checkMedCode = keywordOrCC("MedicationKind", MEDICATION_KIND);
  meds.forEach((e: any, i: number) => {
    const ep = `medications[${i}]`;
    if (!isObj(e)) return err(ep, "must be {date, code, status, dose?}");
    fields(e, ep, ["date", "code", "status", "dose"]);
    const dp = dateTimeProblem(e.date);
    const cal = !dp ? datePart(e.date) : undefined;
    if (dp) err(`${ep}.date`, dp);
    checkMedCode(e.code, `${ep}.code`, cal);
    if (typeof e.status !== "string" || !MED_STATUS.includes(e.status as any)) err(`${ep}.status`, `status ${JSON.stringify(e.status)} is not ${MED_STATUS.join(" or ")}`, cal);
    if (e.dose != null) {
      if (!isObj(e.dose)) err(`${ep}.dose`, "dose must be {value, unit}", cal);
      else {
        fields(e.dose, `${ep}.dose`, ["value", "unit"], cal);
        const dvp = typeof e.dose.value === "number" ? decimalParts(e.dose.value, LIMITS.quantityMaxScale) : null;
        if (!dvp || !(e.dose.value > 0) || !(e.dose.value < LIMITS.quantityLimit))
          err(`${ep}.dose.value`, `dose.value must be a positive decimal below ${LIMITS.quantityLimit.toLocaleString("en-US")} with at most ${LIMITS.quantityMaxScale} decimal places`, cal);
        if (typeof e.dose.unit !== "string" || !e.dose.unit || e.dose.unit.length > LIMITS.unitMaxChars || !UNIT_RE.test(e.dose.unit))
          err(`${ep}.dose.unit`, "dose.unit must be a valid UCUM unit code", cal);
      }
    }
  });

  // bbt & skinTemp
  const checkTempEntries = (name: string, a: unknown, r: [number, number]) => {
    const list = reqArr(name, a);
    if (!list) return;
    const loH = Math.round(r[0] * 100), hiH = Math.round(r[1] * 100);
    list.forEach((e, i) => {
      const ep = `${name}[${i}]`;
      if (!isObj(e)) return err(ep, "must be {date, value, excluded?, excludeReason?}");
      fields(e, ep, ["date", "value", "excluded", "excludeReason"]);
      const dp = dateTimeProblem(e.date);
      const cal = !dp ? datePart(e.date) : undefined;
      if (dp) err(`${ep}.date`, dp);
      const h = typeof e.value === "number" ? toHundredths(e.value) : null;
      if (h == null || h < loH || h > hiH) err(`${ep}.value`, `${JSON.stringify(e.value)} is not a number in ${r[0]}..${r[1]} with at most 2 decimal places`, cal);
      if (e.excluded != null && typeof e.excluded !== "boolean") err(`${ep}.excluded`, "must be boolean", cal);
      if (e.excludeReason != null) {
        if (e.excluded !== true) err(`${ep}.excludeReason`, "excludeReason requires excluded: true", cal);
        else if (typeof e.excludeReason === "string") {
          if (!(EXCLUDE_REASON as readonly string[]).includes(e.excludeReason))
            err(`${ep}.excludeReason`, `${JSON.stringify(e.excludeReason)} is not one of ${EXCLUDE_REASON.join(", ")}; use a CodeableConcept for escapes`, cal);
        } else if (isObj(e.excludeReason)) {
          checkCodeableConcept(e.excludeReason, `${ep}.excludeReason`, cal);
        } else {
          err(`${ep}.excludeReason`, "must be a reason name or CodeableConcept", cal);
        }
      }
    });
  };

  if (m.bbt != null && !isObj(m.bbt)) err("bbt", "must be an object {unit, entries}");
  else if (m.bbt != null) {
    const b = m.bbt;
    fields(b, "bbt", ["unit", "entries"]);
    if (b.unit !== "Cel" && b.unit !== "[degF]") err("bbt.unit", `${JSON.stringify(b.unit)} is not Cel or [degF] (another temperature series can be a custom quantity series)`);
    const r = BBT_RANGE[b.unit] ?? [0, -1];
    checkTempEntries("bbt.entries", b.entries, r);
  }

  if (m.skinTemp != null && !isObj(m.skinTemp)) err("skinTemp", "must be an object {kind, unit, entries}");
  else if (m.skinTemp != null) {
    const t = m.skinTemp;
    fields(t, "skinTemp", ["kind", "unit", "entries"]);
    if (!SKIN_TEMP_KIND.includes(t.kind)) err("skinTemp.kind", `${JSON.stringify(t.kind)} is not ${SKIN_TEMP_KIND.join(" or ")}`);
    if (t.unit !== "Cel" && t.unit !== "[degF]") err("skinTemp.unit", `${JSON.stringify(t.unit)} is not Cel or [degF]`);
    const r = SKIN_TEMP_RANGE[t.kind as SkinTempKind]?.[t.unit as SkinTemp["unit"]] ?? [0, -1];
    checkTempEntries("skinTemp.entries", t.entries, r);
  }

  // conditions
  const conditions = arr("conditions", m.conditions) ?? [];
  const checkCondCode = keywordOrCC("ConditionKind", CONDITION_KIND);
  conditions.forEach((c: any, i: number) => {
    const p = `conditions[${i}]`;
    if (!isObj(c)) return err(p, "must be {code, status?, onset?}");
    fields(c, p, ["code", "status", "onset"]);
    checkCondCode(c.code, `${p}.code`);
    if (c.status != null && !CONDITION_STATUS.includes(c.status)) err(`${p}.status`, `${JSON.stringify(c.status)} is not one of ${CONDITION_STATUS.join(", ")} (omit when not stated)`);
    if (c.onset != null) { const pd = fhirDateProblem(c.onset, "onset"); if (pd) err(`${p}.onset`, pd); }
  });

  // screening answers
  const answers = arr("answers", m.answers) ?? [];
  answers.forEach((a: any, i: number) => {
    const p = `answers[${i}]`;
    if (!isObj(a)) return err(p, "must be {date, question, value}");
    fields(a, p, ["date", "question", "value"]);
    const dp = dateTimeProblem(a.date);
    const cal = !dp ? datePart(a.date) : undefined;
    if (dp) err(`${p}.date`, dp);
    if (!QUESTION_NAMES.includes(a.question)) return err(`${p}.question`, `${JSON.stringify(a.question)} is not one of ${QUESTION_NAMES.join(", ")}`);
    const q = a.question as Question;
    if (isCodedQuestion(q)) {
      if (typeof a.value === "string") {
        if (!answerNames(q).includes(a.value)) err(`${p}.value`, `${JSON.stringify(a.value)} is neither an answer (${answerNames(q).join(", ")}) nor a CodeableConcept`, cal);
      } else if (isObj(a.value)) {
        checkCodeableConcept(a.value, `${p}.value`, cal);
      } else {
        err(`${p}.value`, `${JSON.stringify(a.value)} is neither an answer (${answerNames(q).join(", ")}) nor a CodeableConcept`, cal);
      }
    } else {
      const r = (QUESTIONS[q] as any).range as [number, number];
      if (!isInt(a.value) || a.value < r[0] || a.value > r[1]) err(`${p}.value`, `${JSON.stringify(a.value)} is not an integer in ${r[0]}..${r[1]}`, cal);
    }
  });

  // intervals
  const intervals = arr("intervals", m.intervals) ?? [];
  if (intervals.length > LIMITS.maxIntervals) err("intervals", `has ${intervals.length} intervals (limit ${LIMITS.maxIntervals})`);
  intervals.forEach((x: any, i: number) => {
    const p = `intervals[${i}]`;
    if (!isObj(x)) return err(p, "must be {kind, start, end} or {code, value, start, end}");
    if ("kind" in x && ("code" in x || "value" in x)) err(p, "has both kind and code/value; use one form");
    fields(x, p, "kind" in x ? ["kind", "start", "end"] : ["code", "value", "start", "end"]);
    if ("kind" in x) {
      if (!INTERVAL_KIND.includes(x.kind)) err(`${p}.kind`, `kind ${JSON.stringify(x.kind)} is not one of ${INTERVAL_KIND.join(", ")} (use {code, value} for others)`);
    } else if ("code" in x) {
      const ck = checkCodeableConcept(x.code, `${p}.code`);
      checkCodeableConcept(x.value, `${p}.value`);
      if (ck && !isTextOnlyKey(ck)) {
        if (RESERVED_SERIES_CODES.has(ck) && ![OBS.contraception, OBS.pregnancy, OBS.lactation].some((o) => conceptKey(o.system, o.code) === ck))
          err(`${p}.code`, `${ck} is a built-in per-day series code and cannot be an interval code`);
        if (R4_VITAL_SIGN_CODES.has(ck))
          err(`${p}.code`, `${ck} is an R4 vital-sign code, which requires a subject and category this card does not emit`);
      }
    } else err(p, "must be {kind, start, end} or {code, value, start, end}");
    const sp = calendarDateProblem(x.start), ep = calendarDateProblem(x.end);
    if (sp) err(`${p}.start`, sp);
    if (ep) err(`${p}.end`, ep);
    if (!sp && !ep && x.start > x.end) err(p, `start ${x.start} is after end ${x.end}`);
  });

  // procedures
  const procedures = arr("procedures", m.procedures) ?? [];
  if (procedures.length > LIMITS.maxProcedures) err("procedures", `has ${procedures.length} procedures (limit ${LIMITS.maxProcedures})`);
  procedures.forEach((x: any, i: number) => {
    const p = `procedures[${i}]`;
    if (!isObj(x)) return err(p, "must be {date, code}");
    fields(x, p, ["date", "code"]);
    const pd = fhirDateTimeProblem(x.date, "date");
    if (pd) err(`${p}.date`, pd);
    if (typeof x.code === "string") {
      if (!PROCEDURE.includes(x.code as any)) err(`${p}.code`, `${JSON.stringify(x.code)} is not one of ${PROCEDURE.join(", ")}; use a CodeableConcept for other procedures`);
    } else if (isObj(x.code)) {
      checkCodeableConcept(x.code, `${p}.code`);
    } else {
      err(`${p}.code`, "must be a ProcedureKind or a CodeableConcept");
    }
  });

  // custom series
  const custom = arr("custom", m.custom) ?? [];
  if (custom.length > LIMITS.maxCustomSeries) err("custom", `has ${custom.length} custom series (limit ${LIMITS.maxCustomSeries})`);
  const seenC = new Set<string>();
  const compDef = new Map<string, string>();
  const qtyCheck = (v: unknown, vp: string, d?: string) => {
    const dp = typeof v === "number" ? decimalParts(v, LIMITS.quantityMaxScale) : null;
    if (!dp || !(Math.abs(v as number) < LIMITS.quantityLimit))
      err(vp, `${JSON.stringify(v)} is not a decimal number with |v| < ${LIMITS.quantityLimit.toLocaleString("en-US")} and at most ${LIMITS.quantityMaxScale} decimal places`, d);
  };
  const unitOk = (u: unknown) => typeof u === "string" && UNIT_RE.test(u) && u.length <= LIMITS.unitMaxChars;
  const unitMsg = (u: unknown) => `${JSON.stringify(u)} is not a UCUM code (printable ASCII without spaces, ≤ ${LIMITS.unitMaxChars} characters)`;

  custom.forEach((c: any, i: number) => {
    const p = `custom[${i}]`;
    if (!isObj(c)) return err(p, "must be {code, valueType, entries} (plus unit for quantity, components for components)");
    fields(c, p, c.valueType === "quantity" ? ["code", "valueType", "unit", "entries"] : c.valueType === "components" ? ["code", "valueType", "components", "entries"] : ["code", "valueType", "entries"]);
    const ck = checkCodeableConcept(c.code, `${p}.code`);
    const isVital = !!ck && !isTextOnlyKey(ck) && R4_VITAL_SIGN_CODES.has(ck);
    if (ck) {
      if (!isTextOnlyKey(ck) && RESERVED_SERIES_CODES.has(ck)) err(`${p}.code`, `${ck} is the code of a built-in series; put the values in that built-in (its coded values accept any CodeableConcept as an escape)`);
      if (seenC.has(ck)) err(`${p}.code`, `another custom series already uses ${ck}; one series per code`);
      seenC.add(ck);
    }
    if (c.valueType === "boolean") {
      checkObsSeries(`${p}.entries`, c.entries, (v, vp, d) => { if (typeof v !== "boolean") err(vp, `${JSON.stringify(v)} is not true or false`, d); }, true);
    } else if (c.valueType === "coded") {
      checkObsSeries(`${p}.entries`, c.entries, (v, vp, d) => { checkCodeableConcept(v, vp, d); }, true);
    } else if (c.valueType === "quantity") {
      if (!unitOk(c.unit)) err(`${p}.unit`, unitMsg(c.unit));
      checkObsSeries(`${p}.entries`, c.entries, qtyCheck, true);
    } else if (c.valueType === "components") {
      const comps = Array.isArray(c.components) ? c.components : null;
      if (!comps || comps.length < 1 || comps.length > LIMITS.maxComponents) {
        err(`${p}.components`, `must be an array of 1..${LIMITS.maxComponents} components {code, valueType} (plus unit for quantity)`);
      }
      const compMap = new Map<ConceptKey, { valueType: string; unit?: string }>();
      const validCompKeys: (ConceptKey | null)[] = [];
      (comps ?? []).forEach((k: any, j: number) => {
        const q = `${p}.components[${j}]`;
        if (!isObj(k)) { validCompKeys.push(null); return err(q, "must be {code, valueType} (plus unit for quantity)"); }
        fields(k, q, k.valueType === "quantity" ? ["code", "valueType", "unit"] : ["code", "valueType"]);
        const kc = checkCodeableConcept(k.code, `${q}.code`);
        validCompKeys.push(kc);
        if (kc && compMap.has(kc)) err(`${q}.code`, `another component of this series already uses ${kc}`);
        if (k.valueType === "boolean" || k.valueType === "coded") {
          if (kc && !compMap.has(kc)) compMap.set(kc, { valueType: k.valueType });
        } else if (k.valueType === "quantity") {
          if (!unitOk(k.unit)) err(`${q}.unit`, unitMsg(k.unit));
          else if (isVital && !UCUM_VITALS_COMMON.includes(k.unit))
            err(`${q}.unit`, `${JSON.stringify(k.unit)}: a vital sign's quantity components use one of ${UCUM_VITALS_COMMON.join(", ")} (the R4 vital-signs profile binds them)`);
          if (kc && !compMap.has(kc)) compMap.set(kc, { valueType: "quantity", unit: k.unit });
        } else {
          err(`${q}.valueType`, `${JSON.stringify(k.valueType)} is not boolean, coded or quantity`);
        }
        // a component code has one valueType (and for a quantity one unit) on the whole card
        if (kc && (k.valueType === "boolean" || k.valueType === "coded" || k.valueType === "quantity")) {
          const def = `${k.valueType}|${k.valueType === "quantity" ? k.unit : ""}`;
          if (compDef.has(kc) && compDef.get(kc) !== def) err(q, `${kc} is a component of another series with another valueType or unit; a component code has one valueType and unit on the card`);
          else compDef.set(kc, def);
        }
      });
      const entryList = reqArr(`${p}.entries`, c.entries);
      if (entryList) {
        entryList.forEach((e, ei) => {
          const ep = `${p}.entries[${ei}]`;
          if (!isObj(e)) return err(ep, "must be {date, components}");
          fields(e, ep, ["date", "components"]);
          const dp = dateTimeProblem(e.date);
          const cal = !dp ? datePart(e.date) : undefined;
          if (dp) err(`${ep}.date`, dp);
          if (!Array.isArray(e.components) || e.components.length < 1 || e.components.length > LIMITS.maxComponents) {
            return err(`${ep}.components`, `must be an array of 1..${LIMITS.maxComponents} component values {code, value}`, cal);
          }
          const seenEntryK = new Set<ConceptKey>();
          e.components.forEach((cv: any, ci: number) => {
            const cp = `${ep}.components[${ci}]`;
            if (!isObj(cv)) return err(cp, "must be {code, value}", cal);
            fields(cv, cp, ["code", "value"], cal);
            const cvk = checkCodeableConcept(cv.code, `${cp}.code`, cal);
            if (!cvk) return;
            if (seenEntryK.has(cvk)) { err(`${cp}.code`, `duplicate component ${cvk} in entry`, cal); return; }
            seenEntryK.add(cvk);
            const def = compMap.get(cvk);
            if (!def) { err(`${cp}.code`, `${cvk} is not a declared component of this series`, cal); return; }
            if (def.valueType === "boolean") {
              if (typeof cv.value !== "boolean") err(`${cp}.value`, `${JSON.stringify(cv.value)} is not true or false`, cal);
            } else if (def.valueType === "coded") {
              checkCodeableConcept(cv.value, `${cp}.value`, cal);
            } else if (def.valueType === "quantity") {
              qtyCheck(cv.value, `${cp}.value`, cal);
            }
          });
        });
      }
      // R4 vital-signs profile check for components
      const prof = ck && !isTextOnlyKey(ck) ? VITAL_SIGN_PROFILES[ck] : undefined;
      if (prof?.components && comps) {
        comps.forEach((k: any, j: number) => {
          const kck = validCompKeys[j];
          const us = kck && !isTextOnlyKey(kck) ? prof.components![kck] : undefined;
          if (us && !(k.valueType === "quantity" && us.includes(k.unit)))
            err(k.valueType === "quantity" ? `${p}.components[${j}].unit` : `${p}.components[${j}].valueType`, `${kck} in the R4 ${prof.profile} profile is a quantity in ${us.join(" or ")}`);
        });
      }
    } else err(`${p}.valueType`, `${JSON.stringify(c.valueType)} is not boolean, coded, quantity or components`);

    // R4 vital-signs profile check
    const prof = ck && !isTextOnlyKey(ck) ? VITAL_SIGN_PROFILES[ck] : undefined;
    if (prof?.units && !(c.valueType === "quantity" && prof.units.includes(c.unit)))
      err(c.valueType === "quantity" ? `${p}.unit` : `${p}.valueType`, `${ck} is a vital sign with the R4 ${prof.profile} profile: a quantity series in ${prof.units.join(" or ")}`);
    if (prof?.components && c.valueType !== "components")
      err(`${p}.valueType`, `${ck} is a vital sign with the R4 ${prof.profile} profile: a components series (${Object.keys(prof.components).join(", ")})`);
  });

  // max distinct escape labels (displays + coded texts + text-only concepts)
  const totalLabels = seenDisplays.size + seenTexts.size + seenTextOnly.size;
  if (totalLabels > LIMITS.maxLabels) {
    err("", `has ${totalLabels} distinct escape labels (limit ${LIMITS.maxLabels})`);
  }

  // span across all daily series, intervals, and answers
  const span = datedSpan(m);
  if (span && span.days > MAX_DAYS) err("", `dated facts span ${span.days} days (${span.start}..${span.end}, limit ${MAX_DAYS})`);

  // shlink (embedded SMART Health Link)
  if (m.shlink != null) {
    const shl = m.shlink as any;
    if (!isObj(shl)) {
      err("shlink", "must be an object {url, key, exp?, flag?, label?}");
    } else {
      fields(shl, "shlink", ["url", "key", "exp", "flag", "label"]);
      const enc = new TextEncoder();
      const hasNulOrSurrogate = (s: string) => /[\u0000]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
      if (typeof shl.url !== "string" || !shl.url) {
        err("shlink.url", "url must be a non-empty string");
      } else if (shl.url === "https://") {
        err("shlink.url", "url must not be bare \"https://\"");
      } else if (hasNulOrSurrogate(shl.url)) {
        err("shlink.url", "url contains NUL or unpaired surrogate");
      } else if (enc.encode(shl.url).length > SHL_LIMITS.urlMaxBytes) {
        err("shlink.url", `url exceeds ${SHL_LIMITS.urlMaxBytes} UTF-8 bytes`);
      }
      if (typeof shl.key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(shl.key)) {
        err("shlink.key", "key must be 43 unpadded base64url characters (32 bytes)");
      } else {
        const last = shl.key.charCodeAt(42);
        const v = last >= 65 && last <= 90 ? last - 65 : last >= 97 && last <= 122 ? last - 71 : last >= 48 && last <= 57 ? last + 4 : last === 45 ? 62 : 63;
        if ((v & 0x03) !== 0) err("shlink.key", "non-canonical trailing bits in shlink.key");
      }
      if (shl.exp != null && (!isInt(shl.exp) || shl.exp < 0)) {
        err("shlink.exp", "exp must be a non-negative integer");
      }
      if (shl.flag != null) {
        if (typeof shl.flag !== "string" || !shl.flag) err("shlink.flag", "flag must be a non-empty string");
        else if (hasNulOrSurrogate(shl.flag)) err("shlink.flag", "flag contains NUL or unpaired surrogate");
        else if (enc.encode(shl.flag).length > SHL_LIMITS.flagMaxBytes) err("shlink.flag", `flag exceeds ${SHL_LIMITS.flagMaxBytes} UTF-8 bytes`);
      }
      if (shl.label != null) {
        if (typeof shl.label !== "string" || !shl.label) err("shlink.label", "label must be a non-empty string");
        else if (hasNulOrSurrogate(shl.label)) err("shlink.label", "label contains NUL or unpaired surrogate");
        else if (enc.encode(shl.label).length > SHL_LIMITS.labelMaxBytes) err("shlink.label", `label exceeds ${SHL_LIMITS.labelMaxBytes} UTF-8 bytes`);
      }
    }
  }

  if (out.every((p) => p.level !== "error")) {
    const facts = countFacts(m);
    if (facts > MAX_FACTS) err("", `the model has ${facts} facts (limit ${MAX_FACTS})`);
  }
  return out;
}

export const errors = (m: CycleLog) => validate(m).filter((p) => p.level === "error");

const INT_TOP_KEYS = new Set(["pain", "volume", "sleep", "answers", "shlink"]);
const TEMP_TOP_KEYS = new Set(["bbt", "skinTemp"]);

/**
 * Validate model JSON *text*. Adds what a parsed value cannot show:
 * - Integer-only fields (`pain`, `volume`, `sleep`, numeric `answers`): plain
 *   integers `-?(0|[1-9][0-9]*)`, never `2.0`, `1e1` or `-0`.
 * - Decimal fields (`bbt`, `skinTemp` up to 2 decimals; `medications`, `custom`
 *   up to 6 decimals): plain decimals `-?(0|[1-9][0-9]*)(\.[0-9]{1,N})?`, never
 *   scientific notation or `-0` / `-0.0`.
 * Then parses and runs validate().
 */
export function validateJson(text: string): Problem[] {
  const out: Problem[] = [];
  let depth = 0;
  let topKey = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      const start = i;
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
      }
      if (depth === 1) {
        let j = i + 1;
        while (j < text.length && (text[j] === " " || text[j] === "\t" || text[j] === "\r" || text[j] === "\n")) j++;
        if (text[j] === ":") {
          try { topKey = JSON.parse(text.slice(start, i + 1)); } catch { topKey = ""; }
        }
      }
      continue;
    }
    if (ch === "{" || ch === "[") { depth++; continue; }
    if (ch === "}" || ch === "]") { depth--; if (depth <= 1) topKey = ""; continue; }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const tok = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i))?.[0] ?? ch;
      if (/^-0(\.0+)?([eE][+-]?\d+)?$/.test(tok)) {
        out.push({ level: "error", path: `@${i}`, message: `number "${tok}" at character ${i}: -0 is not allowed; write 0` });
      } else if (/[eE]/.test(tok)) {
        out.push({ level: "error", path: `@${i}`, message: `number "${tok}" at character ${i}: scientific notation is not allowed` });
      } else if (INT_TOP_KEYS.has(topKey)) {
        if (!/^-?(0|[1-9]\d*)$/.test(tok))
          out.push({ level: "error", path: `@${i}`, message: `number "${tok}" at character ${i} in "${topKey}" must be a plain integer -?(0|[1-9][0-9]*)` });
      } else if (TEMP_TOP_KEYS.has(topKey)) {
        if (!/^-?(0|[1-9]\d*)(\.\d{1,2})?$/.test(tok))
          out.push({ level: "error", path: `@${i}`, message: `number "${tok}" at character ${i} in "${topKey}" must be a plain decimal with at most 2 decimal places` });
      } else {
        if (!/^-?(0|[1-9]\d*)(\.\d{1,6})?$/.test(tok))
          out.push({ level: "error", path: `@${i}`, message: `number "${tok}" at character ${i} must be a plain decimal with at most 6 decimal places` });
      }
      i += tok.length - 1;
    }
  }
  let m: unknown;
  try { m = JSON.parse(text); } catch (e) { return [...out, { level: "error", path: "", message: `not JSON: ${String(e)}` }]; }
  return [...out, ...validate(m as CycleLog)];
}

/**
 * Number of facts: the Bundle's entries other than the Patient and the Device
 * (when there is a source), except that a reading with components counts one
 * fact per recorded component (it is one entry).
 */
export function countFacts(m: CycleLog): number {
  let c = 0;
  for (const e of Array.isArray(m.bleeding) ? m.bleeding : []) {
    if (isObj(e)) c += typeof e.value === "string" && e.value !== "no-bleeding" && e.value !== "bleeding" ? 2 : 1;
  }
  for (const k of ["volume", "pain", "symptoms", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex", "mood", "energy", "sleep", "pill", "medications"] as const) {
    const a = (m as any)[k];
    if (Array.isArray(a)) c += a.length;
  }
  if (isObj(m.bbt) && Array.isArray(m.bbt.entries)) c += m.bbt.entries.length;
  if (isObj(m.skinTemp) && Array.isArray(m.skinTemp.entries)) c += m.skinTemp.entries.length;
  for (const s of Array.isArray(m.custom) ? m.custom : []) {
    if (!isObj(s) || !Array.isArray(s.entries)) continue;
    if (s.valueType === "components") {
      for (const e of s.entries) if (isObj(e) && Array.isArray(e.components)) c += e.components.length;
    } else {
      c += s.entries.length;
    }
  }
  c += (Array.isArray(m.intervals) ? m.intervals.length : 0)
    + (Array.isArray(m.procedures) ? m.procedures.length : 0)
    + (Array.isArray(m.conditions) ? m.conditions.length : 0)
    + (Array.isArray(m.answers) ? m.answers.length : 0);
  return c;
}
