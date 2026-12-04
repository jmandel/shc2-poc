// Pure model edits for the squeeze lab: take a time span from the end of the window, switch categories off,
// round temperatures and sleep to an approved grid, round or drop times of day, and keep one entry a day. No DOM; tested in shared.test.ts. Every day is read with dayEntries() (plain or entries form alike) and the result always goes
// through the model's own normalize().

import { addDays, dayDiff, dayEntries, normalize, PER_DAY_SERIES, perDaySeries, timeSecs, type CycleYear, type DayEntry } from "../../codecs/cycle-year/model.ts";
import { BLEEDING } from "../../codecs/cycle-year/vocab.ts";
import { roundTime } from "../../codecs/cycle-year/lift/steps.ts";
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
  { id: "coverage", label: TERMS.coverage },
  { id: "answers", label: "Screening answers" },
  { id: "custom", label: "Custom series" },
  { id: "source", label: TERMS.source },
  { id: "identity", label: "Identity (name, birth date)" },
] as const;
export type ToggleId = (typeof TOGGLES)[number]["id"];

const DAILY: Partial<Record<ToggleId, (keyof CycleYear)[]>> = {
  bleeding: ["bleeding"], volume: ["volume"], pain: ["pain"], mucus: ["mucus"], tests: ["ovulationTest", "progesteroneTest", "pregnancyTest"],
  sex: ["sex"], mood: ["mood"], energy: ["energy"], sleep: ["sleep"], pill: ["pill"],
};

/** True when the model records anything in this category. */
export function hasData(m: CycleYear, id: ToggleId): boolean {
  const daily = DAILY[id];
  const any = (a: unknown[] | undefined | null, set = false) => (a ?? []).some((v) => dayEntries(v, set).length > 0);
  if (daily) return daily.some((k) => any(m[k] as unknown[]));
  switch (id) {
    case "symptoms": return any(m.symptoms, true);
    case "medications": return any(m.medications, true);
    case "bbt": return !!m.bbt && any(m.bbt.values);
    case "skinTemp": return !!m.skinTemp && any(m.skinTemp.values);
    case "context": return m.intervals.length > 0 || m.procedures.length > 0;
    case "conditions": return m.conditions.length > 0;
    case "coverage": return m.coverage.length > 0;
    case "answers": return m.answers.length > 0;
    case "custom": return m.custom.length > 0;
    case "source": return m.source != null;
    case "identity": return m.patient != null;
  }
  return false;
}

/** Removes every fact in a category. */
function clear(m: CycleYear, id: ToggleId): void {
  const nul = () => Array.from({ length: m.days }, () => null);
  const sets = () => Array.from({ length: m.days }, () => []);
  const daily = DAILY[id];
  if (daily) { for (const k of daily) (m as any)[k] = nul(); return; }
  switch (id) {
    case "symptoms": m.symptoms = sets(); break;
    case "medications": m.medications = sets(); break;
    case "bbt": m.bbt = null; break;
    case "skinTemp": m.skinTemp = null; break;
    case "context": m.intervals = []; m.procedures = []; break;
    case "conditions": m.conditions = []; break;
    case "coverage": m.coverage = []; break;
    case "answers": m.answers = []; break;
    case "custom": m.custom = []; break;
    case "source": m.source = null; break;
    case "identity": m.patient = null; break;
  }
}

export const SPAN_MONTHS = [1, 3, 6, 9, 12] as const;

function addMonths(date: string, months: number): string {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, mo - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export interface Span { key: string; label: string; days: number }

/**
 * The spans offered for a model: N calendar months ending on the window's last day, then the whole
 * window. A span that would be as long as the window is folded into "whole window".
 */
export function spans(m: CycleYear): Span[] {
  const end = addDays(m.start, m.days); // the day after the last day
  const out: Span[] = [];
  for (const n of SPAN_MONTHS) {
    const days = dayDiff(addMonths(end, -n), end);
    if (days >= m.days) break;
    out.push({ key: `${n}m`, label: `${n} month${n > 1 ? "s" : ""} (${days} days)`, days });
  }
  out.push({ key: "all", label: `whole window (${m.days} days)`, days: m.days });
  return out;
}

/**
 * The last `days` days of the window. Intervals and completeness statements are clipped to the new
 * window; answers before it are dropped. Procedures keep their dates: one before the new window is
 * surgical history, which the model carries with its date.
 */
export function lastDays(m: CycleYear, days: number): CycleYear {
  if (!Number.isInteger(days) || days < 1) throw new Error("a span is at least one day");
  if (days >= m.days) return normalize(m);
  const from = m.days - days, to = m.days;
  const cut = <T>(a: T[]) => a.slice(from, to);
  const out: CycleYear = {
    ...m,
    start: addDays(m.start, from),
    days,
    bleeding: cut(m.bleeding), volume: cut(m.volume), pain: cut(m.pain), symptoms: cut(m.symptoms),
    bbt: m.bbt ? { ...m.bbt, values: cut(m.bbt.values) } : null,
    skinTemp: m.skinTemp ? { ...m.skinTemp, values: cut(m.skinTemp.values) } : null,
    coverage: m.coverage.filter((x) => x.end >= from).map((x) => ({ ...x, start: Math.max(x.start, from) - from, end: x.end - from })),
    answers: m.answers.filter((x) => x.day >= from).map((x) => ({ ...x, day: x.day - from })),
    mucus: cut(m.mucus), ovulationTest: cut(m.ovulationTest), progesteroneTest: cut(m.progesteroneTest), pregnancyTest: cut(m.pregnancyTest),
    sex: cut(m.sex), mood: cut(m.mood), energy: cut(m.energy), sleep: cut(m.sleep), pill: cut(m.pill), medications: cut(m.medications),
    intervals: m.intervals.filter((x) => x.end >= from).map((x) => ({ ...x, start: Math.max(x.start, from) - from, end: x.end - from })),
    procedures: m.procedures.map((x) => ({ ...x })),
    custom: m.custom.map((c) => ({ ...c, values: cut(c.values as unknown[]) }) as typeof c),
    labels: { ...m.labels },
  };
  return normalize(pruneTimes(out));
}

/**
 * A procedure keeps its time only inside the window (one before the window is surgical history, which
 * has no time). Changes `m` and returns it. Times of per-day entries go with their entries.
 */
export function pruneTimes(m: CycleYear): CycleYear {
  const end = addDays(m.start, m.days - 1);
  m.procedures = (m.procedures ?? []).map((p) => (p.time != null && !(p.date.length === 10 && p.date >= m.start && p.date <= end) ? (({ time: _t, ...rest }) => rest)(p) : p));
  return m;
}


/** The roundings the owner has approved (lift's approval table): temperatures to 0.05 or 0.1, sleep to 5 minutes. */
export interface Resolution {
  /** Sleep step in minutes; 1 keeps the values as recorded. */
  sleepStep: 1 | 5;
  /** Basal temperature grid in hundredths of a degree. */
  bbtStep: 1 | 5 | 10;
  /** Wearable skin temperature grid in hundredths of a degree. */
  skinTempStep: 1 | 5 | 10;
}
export const FULL_RESOLUTION: Resolution = { sleepStep: 1, bbtStep: 1, skinTempStep: 1 };

/* ---- per-day entries ---- */

/** The heaviness of a bleeding value (BLEEDING is in rising order: no bleeding, flow none, bleeding of unknown amount, spotting … heavy). */
const heaviness = (v: unknown) => (BLEEDING as readonly unknown[]).indexOf(v);

/**
 * One day's entries after an edit. Every entry is a fact of its own (MODEL.md §8: repeats are never merged, and
 * entries may disagree), so nothing is merged or chosen here; only a reading left with no component recorded is
 * no entry at all.
 */
function tidy(es: DayEntry[], reading = false): DayEntry[] {
  return reading ? es.filter((e) => Array.isArray(e.value) && e.value.some((v) => v != null)) : es;
}

/** Rewrites every per-day series day by day (built-ins and custom series); `f` gets and returns the day's entries. */
function eachDay(m: CycleYear, f: (name: string, set: boolean, es: DayEntry[]) => DayEntry[]): void {
  for (const s of perDaySeries(m)) {
    const slots = s.slots.map((slot) => {
      const es = dayEntries(slot, s.set);
      if (!es.length) return slot;
      const next = tidy(f(s.name, s.set, es), m.custom.some((c) => c.code === s.name && c.shape === "components"));
      return next.length ? next.map((e) => (e.time == null ? { value: e.value } : { value: e.value, time: e.time })) : s.set ? [] : null;
    });
    if (s.name === "bbt" || s.name === "skinTemp") { const x = (m as any)[s.name]; if (x) x.values = slots; }
    else if ((PER_DAY_SERIES as readonly string[]).includes(s.name)) (m as any)[s.name] = slots;
    else { const c = m.custom.find((x) => x.code === s.name); if (c) (c as any).values = slots; }
  }
}
/** Maps the values of one series, entry by entry. */
function mapValues(m: CycleYear, series: string, f: (v: any) => any): void {
  eachDay(m, (name, _set, es) => (name === series ? es.map((e) => ({ ...e, value: f(e.value) })) : es));
}

/** Times of day on the card: as recorded, to the minute (seconds dropped), to the nearest 5 minutes, or left out (each entry keeps its day). */
export type TimesSetting = "keep" | 1 | 5 | "drop";
export function applyTimes(model: CycleYear, setting: TimesSetting): CycleYear {
  if (setting === "keep") return model;
  const m = structuredClone(model);
  // rounded as the planner rounds (lift's roundTime), always from the recorded time
  const f = (t: string | null | undefined) => (t == null || setting === "drop" ? null : roundTime(t, setting));
  eachDay(m, (_n, _s, es) => es.map((e) => ({ ...e, time: f(e.time) })));
  m.answers = m.answers.map((a) => { const t = f(a.time); const { time: _t, ...rest } = a; return t == null ? rest : { ...rest, time: t }; }) as typeof m.answers;
  m.procedures = m.procedures.map((p) => { const t = f(p.time); const { time: _t, ...rest } = p; return t == null ? rest : { ...rest, time: t }; }) as typeof m.procedures;
  return normalize(m);
}

/**
 * One entry a day for every series: for bleeding the day's heaviest entry, for any other single-valued series
 * the latest (by time; an entry without a time counts as earliest), and for a set series each item once (its
 * latest occurrence). The entry keeps its time.
 */
export function oneEntryADay(model: CycleYear): CycleYear {
  const m = structuredClone(model);
  const later = (a: DayEntry, b: DayEntry) => (a.time == null ? -1 : b.time == null ? 1 : timeSecs(a.time) - timeSecs(b.time));
  eachDay(m, (name, set, es) => {
    if (es.length < 2) return es;
    if (set) { const by = new Map<string, DayEntry>(); for (const e of [...es].sort(later)) by.set(JSON.stringify(e.value), e); return [...by.values()]; }
    if (name === "bleeding") return [es.reduce((a, b) => (heaviness(b.value) > heaviness(a.value) ? b : a))];
    return [[...es].sort(later).at(-1)!];
  });
  return normalize(m);
}

/** Days with more than one entry of a series, over the whole model. */
export function multiEntryDays(m: CycleYear): number {
  let n = 0;
  for (const s of perDaySeries(m)) for (const slot of s.slots) {
    const es = dayEntries(slot, s.set);
    if (s.set ? new Set(es.map((e) => JSON.stringify(e.value))).size < es.length : es.length > 1) n++;
  }
  return n;
}
/** Whether any entry, answer or procedure carries a time of day. */
export function hasTimes(m: CycleYear): boolean {
  return perDaySeries(m).some((s) => s.slots.some((slot) => dayEntries(slot, s.set).some((e) => e.time != null)))
    || m.answers.some((a) => a.time != null) || m.procedures.some((p) => p.time != null);
}

/** Rounds sleep, basal and skin temperature to an approved grid, entry by entry. */
export function applyResolution(model: CycleYear, r: Resolution): CycleYear {
  const m = normalize(model);
  const round = (v: number, step: number) => Math.floor(v / step + 0.5) * step;
  const num = (step: number, max = Infinity) => (v: any) => (typeof v === "number" ? Math.min(max, round(v, step)) : v);
  if (r.sleepStep !== 1) mapValues(m, "sleep", num(r.sleepStep, 1440));
  if (r.bbtStep !== 1) mapValues(m, "bbt", num(r.bbtStep));
  if (r.skinTempStep !== 1) mapValues(m, "skinTemp", num(r.skinTempStep));
  return normalize(m);
}

export interface LabSettings {
  spanDays: number; off: ToggleId[];
  resolution?: Resolution;
  /** Times of day: as recorded (default), or left out. */
  times?: TimesSetting;
  /** Keep one entry a day for every series. */
  oneEntry?: boolean;
}

/** Times, one entry a day, resolution, then span, then categories off. */
export function editModel(m: CycleYear, s: LabSettings): CycleYear {
  let w = applyTimes(m, s.times ?? "keep");
  if (s.oneEntry) w = oneEntryADay(w);
  const sliced = lastDays(s.resolution ? applyResolution(w, s.resolution) : w, s.spanDays);
  const work = structuredClone(sliced);
  for (const id of s.off) clear(work, id);
  return normalize(pruneTimes(work));
}
