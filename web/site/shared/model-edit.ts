// Pure model edits for the squeeze lab: take a time span from the end of the dated span, switch categories off,
// drop times of day, drop app displays, and keep one entry a day. No DOM; tested in shared.test.ts.
// Every per-day series is a uniform `{ date, ... }[]` array and the result always goes through normalize().

import {
  addDays, ccToKey, compareTime, datedSpan, datePart, dayDiff, isCodeableConcept, MEDICATION_KEY_BY_KIND, normalize, PER_DAY_SERIES, perDaySeries, SYMPTOM_KEY_BY_KIND, timePart,
  type CodeableConcept, type CycleLog,
} from "../../../codecs/cycle-log/model-lib.ts";
import { BLEEDING, CODED_SERIES } from "../../../codecs/cycle-log/vocab.ts";
import { TERMS } from "./terms.ts";

/** Categories a reader can switch off, in the order the lab lists them. */
export const TOGGLES = [
  { id: "bleeding", label: TERMS.bleeding },
  { id: "volume", label: "Measured volume" },
  { id: "pain", label: "Pain" },
  { id: "symptoms", label: "Symptoms" },
  { id: "bbt", label: "Basal temperature" },
  { id: "skinTemp", label: "Skin temperature (wearable)" },
  { id: "mucus", label: "Cervical mucus" },
  { id: "tests", label: TERMS.tests },
  { id: "sex", label: "Sexual activity" },
  { id: "mood", label: "Mood" },
  { id: "energy", label: "Energy" },
  { id: "sleep", label: "Sleep" },
  { id: "pill", label: "Pill log" },
  { id: "medications", label: "Medications" },
  { id: "context", label: TERMS.context },
  { id: "conditions", label: "Reported conditions" },
  { id: "answers", label: "Screening answers" },
  { id: "custom", label: "Custom series" },
  { id: "source", label: TERMS.source },
  { id: "identity", label: "Identity (name, birth date)" },
] as const;
export type ToggleId = (typeof TOGGLES)[number]["id"];

const DAILY: Partial<Record<ToggleId, (keyof CycleLog)[]>> = {
  bleeding: ["bleeding"], volume: ["volume"], pain: ["pain"], mucus: ["mucus"], tests: ["ovulationTest", "progesteroneTest", "pregnancyTest"],
  sex: ["sex"], mood: ["mood"], energy: ["energy"], sleep: ["sleep"], pill: ["pill"],
};

/** True when the model records anything in this category. */
export function hasData(m: CycleLog, id: ToggleId): boolean {
  const daily = DAILY[id];
  if (daily) return daily.some((k) => ((m[k] as unknown[] | undefined)?.length ?? 0) > 0);
  switch (id) {
    case "symptoms": return (m.symptoms?.length ?? 0) > 0;
    case "medications": return (m.medications?.length ?? 0) > 0;
    case "bbt": return (m.bbt?.entries?.length ?? 0) > 0;
    case "skinTemp": return (m.skinTemp?.entries?.length ?? 0) > 0;
    case "context": return (m.intervals?.length ?? 0) > 0 || (m.procedures?.length ?? 0) > 0;
    case "conditions": return (m.conditions?.length ?? 0) > 0;
    case "answers": return (m.answers?.length ?? 0) > 0;
    case "custom": return (m.custom ?? []).some((c) => (c.entries?.length ?? 0) > 0);
    case "source": return m.source != null;
    case "identity": return !!(m.patient && (m.patient.family || m.patient.given?.length || m.patient.birthDate));
  }
  return false;
}

/** Removes every fact in a category. */
export function clear(m: CycleLog, id: ToggleId): void {
  const daily = DAILY[id];
  if (daily) { for (const k of daily) delete (m as any)[k]; return; }
  switch (id) {
    case "symptoms": delete m.symptoms; break;
    case "medications": delete m.medications; break;
    case "bbt": delete m.bbt; break;
    case "skinTemp": delete m.skinTemp; break;
    case "context": delete m.intervals; delete m.procedures; break;
    case "conditions": delete m.conditions; break;
    case "answers": delete m.answers; break;
    case "custom": delete m.custom; break;
    case "source": delete m.source; break;
    case "identity": delete m.patient; break;
  }
}

export const SPAN_MONTHS = [1, 3, 6, 9, 12, 24, 36, 60] as const;

function addMonths(date: string, months: number): string {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, mo - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export interface Span { key: string; label: string; days: number }

/**
 * The spans offered for a model: N calendar months ending on the last dated entry, then the whole
 * span. A span that would be as long as the span is folded into "whole window".
 */
export function spans(m: CycleLog): Span[] {
  const sp = datedSpan(m);
  if (!sp) return [{ key: "all", label: "whole window (0 days)", days: 0 }];
  const end = addDays(sp.end, 1); // the day after the last dated day
  const out: Span[] = [];
  for (const n of SPAN_MONTHS) {
    const days = dayDiff(addMonths(end, -n), end);
    if (days >= sp.days) break;
    out.push({ key: `${n}m`, label: `${n >= 24 && n % 12 === 0 ? `${n / 12} years` : `${n} month${n > 1 ? "s" : ""}`} (${days} days)`, days });
  }
  out.push({ key: "all", label: `whole window (${sp.days} days)`, days: sp.days });
  return out;
}

/**
 * The last `days` days ending on the model's latest dated entry. Intervals are clipped to the cut
 * start; answers before it are dropped. Procedures keep their dates (those before the cut start
 * remain as surgical history).
 */
export function lastDays(m: CycleLog, days: number): CycleLog {
  if (!Number.isInteger(days) || days < 1) throw new Error("a span is at least one day");
  const sp = datedSpan(m);
  if (!sp || days >= sp.days) return normalize(m);
  const cutStart = addDays(sp.end, -(days - 1));
  const cutArr = <T extends { date: string }>(arr: T[] | undefined): T[] | undefined =>
    arr?.filter((e) => datePart(e.date) >= cutStart);
  const out: CycleLog = {
    ...m,
    bleeding: cutArr(m.bleeding),
    volume: cutArr(m.volume),
    pain: cutArr(m.pain),
    symptoms: cutArr(m.symptoms),
    bbt: m.bbt ? { ...m.bbt, entries: cutArr(m.bbt.entries) ?? [] } : undefined,
    skinTemp: m.skinTemp ? { ...m.skinTemp, entries: cutArr(m.skinTemp.entries) ?? [] } : undefined,
    answers: cutArr(m.answers),
    mucus: cutArr(m.mucus),
    ovulationTest: cutArr(m.ovulationTest),
    progesteroneTest: cutArr(m.progesteroneTest),
    pregnancyTest: cutArr(m.pregnancyTest),
    sex: cutArr(m.sex),
    mood: cutArr(m.mood),
    energy: cutArr(m.energy),
    sleep: cutArr(m.sleep),
    pill: cutArr(m.pill),
    medications: cutArr(m.medications),
    intervals: m.intervals
      ?.filter((x) => x.end >= cutStart)
      .map((x) => ({ ...x, start: x.start < cutStart ? cutStart : x.start })),
    procedures: m.procedures?.map((x) => ({ ...x })),
    custom: m.custom?.map((c) => {
      switch (c.valueType) {
        case "boolean": return { ...c, entries: cutArr(c.entries) ?? [] };
        case "coded": return { ...c, entries: cutArr(c.entries) ?? [] };
        case "quantity": return { ...c, entries: cutArr(c.entries) ?? [] };
        case "components": return { ...c, entries: cutArr(c.entries) ?? [] };
      }
    }),
  };
  return normalize(pruneTimes(out));
}

/**
 * A procedure keeps its time only when its date is full precision (YYYY-MM-DD) and within the
 * model's dated span (if any). Changes `m` and returns it.
 */
export function pruneTimes(m: CycleLog): CycleLog {
  const sp = datedSpan(m);
  if (m.procedures?.length) {
    m.procedures = m.procedures.map((p) => {
      if (timePart(p.date) == null) return p;
      const d = datePart(p.date);
      const keep = d.length === 10 && (!sp || (d >= sp.start && d <= sp.end));
      return keep ? p : { ...p, date: d };
    });
  }
  return m;
}

/* ---- per-day entries ---- */

/** The heaviness of a bleeding value (BLEEDING is in rising order: no bleeding, flow none, bleeding of unknown amount, spotting … heavy). */
const heaviness = (v: unknown) => (BLEEDING as readonly unknown[]).indexOf(v);

const isSetSeries = (m: CycleLog, name: string): boolean =>
  name === "symptoms" || name === "medications" || (m.custom ?? []).some((c) => ccToKey(c.code) === name && c.valueType === "coded");

const medConceptKey = (v: string | CodeableConcept): string =>
  typeof v === "string" ? (MEDICATION_KEY_BY_KIND as Record<string, string>)[v] ?? v : ccToKey(v);
const symOrCodedKey = (v: string | CodeableConcept): string =>
  typeof v === "string" ? (SYMPTOM_KEY_BY_KIND as Record<string, string>)[v] ?? v : ccToKey(v);

/** Identity of one item inside a set series (symptoms, medications, custom coded) for deduplication on one day. */
function setItemKey(name: string, e: Record<string, any>): string {
  if (name === "medications") return JSON.stringify({ code: medConceptKey(e.code), status: e.status, dose: e.dose ?? null });
  return symOrCodedKey(e.value);
}

/** Rewrites every per-day series date by date (built-ins and custom series); `f` gets and returns the day's entries. */
export function eachDay(
  m: CycleLog,
  f: (name: string, set: boolean, es: { date: string; [key: string]: any }[]) => { date: string; [key: string]: any }[],
): void {
  for (const s of perDaySeries(m)) {
    const isTemp = s.name === "bbt" || s.name === "skinTemp";
    const set = isSetSeries(m, s.name);
    const isReading = (m.custom ?? []).some((c) => ccToKey(c.code) === s.name && c.valueType === "components");
    const byDate = new Map<string, { date: string; [key: string]: any }[]>();
    for (const e of s.entries) {
      const d = datePart(e.date);
      (byDate.get(d) ?? byDate.set(d, []).get(d)!).push(e);
    }
    const nextEntries: { date: string; [key: string]: any }[] = [];
    for (const es of byDate.values()) {
      const next = f(s.name, set, es);
      for (const e of next) {
        if (isReading && (!Array.isArray(e.components) || e.components.length === 0)) continue;
        nextEntries.push(e);
      }
    }
    if (isTemp) { const x = (m as any)[s.name]; if (x) x.entries = nextEntries; }
    else if ((PER_DAY_SERIES as readonly string[]).includes(s.name)) (m as any)[s.name] = nextEntries;
    else { const c = (m.custom ?? []).find((x) => ccToKey(x.code) === s.name); if (c) (c as any).entries = nextEntries; }
  }
}

/** Times of day on the card: strictly omission-only (as recorded, or dropped — each entry keeps its day). */
export type TimesSetting = "keep" | "drop";
export function applyTimes(model: CycleLog, setting: TimesSetting): CycleLog {
  if (setting === "keep") return model;
  const m = structuredClone(model);
  eachDay(m, (_n, _s, es) => es.map((e) => ({ ...e, date: datePart(e.date) })));
  if (m.answers) m.answers = m.answers.map((a) => ({ ...a, date: datePart(a.date) }));
  if (m.procedures) m.procedures = m.procedures.map((p) => ({ ...p, date: datePart(p.date) }));
  return normalize(m);
}
export const dropTimes = (model: CycleLog): CycleLog => applyTimes(model, "drop");

/** Drops optional `display` and `text` on coded escapes (codes remain as recorded; text-only `{ text }` concepts are kept intact). */
export function dropLabels(model: CycleLog): CycleLog {
  const m = structuredClone(model);
  const strip = (v: unknown) => {
    if (isCodeableConcept(v) && "coding" in v && Array.isArray(v.coding) && v.coding.length === 1) {
      delete v.coding[0].display;
      delete v.text;
    }
  };
  for (const e of m.symptoms ?? []) strip(e.value);
  for (const e of m.medications ?? []) strip(e.code);
  for (const t of [m.bbt, m.skinTemp]) for (const e of t?.entries ?? []) strip(e.excludeReason);
  for (const s of CODED_SERIES) for (const e of (m as any)[s] ?? []) strip(e.value);
  for (const iv of m.intervals ?? []) if ("code" in iv) { strip(iv.code); strip(iv.value); }
  for (const p of m.procedures ?? []) strip(p.code);
  for (const c of m.conditions ?? []) strip(c.code);
  for (const a of m.answers ?? []) strip(a.value);
  for (const c of m.custom ?? []) {
    strip(c.code);
    if (c.valueType === "coded") for (const e of c.entries) strip(e.value);
    else if (c.valueType === "components") {
      for (const k of c.components) strip(k.code);
      for (const e of c.entries) for (const cv of e.components) { strip(cv.code); strip(cv.value); }
    }
  }
  return normalize(m);
}

/**
 * One entry a day for every series: for bleeding the day's heaviest entry, for any other single-valued series
 * the latest (by time; an entry without a time counts as earliest), and for a set series each item once (its
 * latest occurrence). The entry keeps its time.
 */
export function oneEntryADay(model: CycleLog): CycleLog {
  const m = structuredClone(model);
  const later = (a: { date: string }, b: { date: string }) => compareTime(timePart(a.date), timePart(b.date));
  eachDay(m, (name, set, es) => {
    if (es.length < 2) return es;
    if (set) {
      const by = new Map<string, { date: string; [key: string]: any }>();
      for (const e of [...es].sort(later)) by.set(setItemKey(name, e), e);
      return [...by.values()];
    }
    if (name === "bleeding") return [es.reduce((a, b) => (heaviness(b.value) > heaviness(a.value) ? b : a))];
    return [[...es].sort(later).at(-1)!];
  });
  return normalize(m);
}

/** Days with more than one entry of a series, over the whole model. */
export function multiEntryDays(m: CycleLog): number {
  let n = 0;
  for (const s of perDaySeries(m)) {
    const set = isSetSeries(m, s.name);
    const byDate = new Map<string, { date: string; [key: string]: any }[]>();
    for (const e of s.entries) {
      const d = datePart(e.date);
      (byDate.get(d) ?? byDate.set(d, []).get(d)!).push(e);
    }
    for (const es of byDate.values()) {
      if (set ? new Set(es.map((e) => setItemKey(s.name, e))).size < es.length : es.length > 1) n++;
    }
  }
  return n;
}
/** Whether any entry, answer or procedure carries a time of day. */
export function hasTimes(m: CycleLog): boolean {
  return perDaySeries(m).some((s) => s.entries.some((e) => timePart(e.date) != null))
    || (m.answers ?? []).some((a) => timePart(a.date) != null)
    || (m.procedures ?? []).some((p) => timePart(p.date) != null);
}

export interface LabSettings {
  spanDays: number; off: ToggleId[];
  /** Times of day: as recorded (default), or dropped. */
  times?: TimesSetting;
  /** Keep one entry a day for every series. */
  oneEntry?: boolean;
}

/** Omission-only edits: times, one entry a day, span, then categories off (recorded values are never altered). */
export function editModel(m: CycleLog, s: LabSettings): CycleLog {
  let w = applyTimes(m, s.times ?? "keep");
  if (s.oneEntry) w = oneEntryADay(w);
  const sp = datedSpan(w);
  const sliced = sp && s.spanDays > 0 ? lastDays(w, s.spanDays) : normalize(w);
  const work = structuredClone(sliced);
  for (const id of s.off) clear(work, id);
  return normalize(pruneTimes(work));
}
