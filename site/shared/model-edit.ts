// Pure model edits for the squeeze lab: take a time span from the end of the window, switch
// categories off, change the resolution of sleep, mood, temperatures and measured volume, round or
// drop times of day, and keep one entry a day. No DOM; tested in shared.test.ts. Every day is read
// with dayEntries() (plain or entries form alike) and the result always goes through the model's own
// normalize(), which writes a day back in the plain form when one untimed entry remains.

import { addDays, dayDiff, dayEntries, MOOD, normalize, PER_DAY_SERIES, perDaySeries, timeSecs, type CycleYear, type DayEntry } from "../../codecs/cycle-year/model.ts";
import { BLEEDING } from "../../codecs/cycle-year/vocab.ts";
import { MOOD_MAP } from "../../codecs/cycle-year/coarsen.ts";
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


export interface Resolution {
  /** Sleep step in minutes; 1 keeps the values as recorded. */
  sleepStep: 1 | 15 | 30 | 60;
  moodPoints: 7 | 5 | 3;
  /** Basal temperature grid in hundredths of a degree. */
  bbtStep: 1 | 5 | 10;
  /** Wearable skin temperature grid in hundredths of a degree. */
  skinTempStep: 1 | 5 | 10;
  /** Measured volume grid in mL. */
  volumeStep: 1 | 5 | 10;
}
export const FULL_RESOLUTION: Resolution = { sleepStep: 1, moodPoints: 7, bbtStep: 1, skinTempStep: 1, volumeStep: 1 };

/* ---- per-day entries ---- */

/** The heaviness of a bleeding value (BLEEDING is in rising order: no bleeding, flow none, bleeding of unknown amount, spotting … heavy). */
const heaviness = (v: unknown) => (BLEEDING as readonly unknown[]).indexOf(v);
const bleeds = (v: unknown) => v !== "no-bleeding" && v !== "flow-none";
const key = (e: DayEntry) => `${JSON.stringify(e.value)}@${e.time}`;

/**
 * One day's entries made valid again after an edit: identical entries once; a reading with components, one per
 * time and one untimed; for bleeding, one state per time
 * (the heaviest), at most one entry without a time (the heaviest), and timed entries that agree with it.
 */
function tidy(name: string, es: DayEntry[], reading = false): DayEntry[] {
  const seen = new Set<string>();
  let out = es.filter((e) => (seen.has(key(e)) ? false : (seen.add(key(e)), true)));
  // a reading with components is identified by its time: one per time, and one without a time (the last given)
  if (reading) { const at = new Map<string | null, DayEntry>(); for (const e of out) at.set(e.time, e); return [...at.values()]; }
  if (name !== "bleeding") return out;
  const best = new Map<string | null, DayEntry>();
  for (const e of out) { const b = best.get(e.time); if (!b || heaviness(e.value) > heaviness(b.value)) best.set(e.time, e); }
  out = [...best.values()];
  const untimed = best.get(null);
  if (untimed) out = out.filter((e) => e.time == null || bleeds(e.value) === bleeds(untimed.value));
  return out;
}

/** Rewrites every per-day series day by day (built-ins and custom series); `f` gets and returns the day's entries. */
function eachDay(m: CycleYear, f: (name: string, set: boolean, es: DayEntry[]) => DayEntry[]): void {
  for (const s of perDaySeries(m)) {
    const slots = s.slots.map((slot) => {
      const es = dayEntries(slot, s.set);
      if (!es.length) return slot;
      const next = tidy(s.name, f(s.name, s.set, es), m.custom.some((c) => c.code === s.name && c.shape === "components"));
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

/** Times of day on the card: as recorded, rounded to 5, 15 or 60 minutes (seconds dropped), or dropped. */
export type TimesSetting = "keep" | 5 | 15 | 60 | "drop";
/** A time rounded to `step` minutes, ties upward, never past 23:59 (a time that would round to midnight is rounded down). */
export function roundTime(t: string, step: number): string {
  const mins = Math.floor(timeSecs(t) / 60 + (timeSecs(t) % 60 >= 30 ? 1 : 0));
  let r = Math.floor(mins / step + 0.5) * step;
  if (r >= 1440) r = Math.floor((1439) / step) * step;
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}${t.slice(-6)}`;
}
export function applyTimes(model: CycleYear, setting: TimesSetting): CycleYear {
  if (setting === "keep") return model;
  const m = structuredClone(model);
  const f = (t: string | null | undefined) => (t == null ? null : setting === "drop" ? null : roundTime(t, setting));
  eachDay(m, (_n, _s, es) => es.map((e) => ({ ...e, time: f(e.time) })));
  m.answers = m.answers.map((a) => { const t = f(a.time); const { time: _t, ...rest } = a; return t == null ? rest : { ...rest, time: t }; }) as typeof m.answers;
  // two answers to one question on one day are told apart by their times: without them, the latest stays
  if (setting === "drop") { const by = new Map<string, number>(); m.answers.forEach((a, i) => by.set(`${a.question}@${a.day}`, i)); m.answers = m.answers.filter((a, i) => by.get(`${a.question}@${a.day}`) === i); }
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

/** Changes the resolution of sleep, mood, basal and skin temperature and measured volume, entry by entry (as coarsen.ts does for plain days). */
export function applyResolution(model: CycleYear, r: Resolution): CycleYear {
  const m = normalize(model);
  const round = (v: number, step: number) => Math.floor(v / step + 0.5) * step;
  const num = (step: number, max = Infinity) => (v: any) => (typeof v === "number" ? Math.min(max, round(v, step)) : v);
  if (r.sleepStep !== 1) mapValues(m, "sleep", num(r.sleepStep, 1440));
  if (r.moodPoints !== 7) { const map = MOOD_MAP[r.moodPoints]; mapValues(m, "mood", (v) => { const i = (MOOD as readonly string[]).indexOf(v); return i < 0 ? v : MOOD[map[i] - 1]; }); }
  if (r.bbtStep !== 1) mapValues(m, "bbt", num(r.bbtStep));
  if (r.skinTempStep !== 1) mapValues(m, "skinTemp", num(r.skinTempStep));
  if (r.volumeStep !== 1) mapValues(m, "volume", num(r.volumeStep, 500));
  return normalize(m);
}

export interface LabSettings {
  spanDays: number; off: ToggleId[]; resolution: Resolution;
  /** Times of day: as recorded (default), rounded, or dropped. */
  times?: TimesSetting;
  /** Keep one entry a day for every series. */
  oneEntry?: boolean;
}

/** Times, one entry a day, resolution, then span, then categories off. */
export function editModel(m: CycleYear, s: LabSettings): CycleYear {
  let w = applyTimes(m, s.times ?? "keep");
  if (s.oneEntry) w = oneEntryADay(w);
  const sliced = lastDays(applyResolution(w, s.resolution), s.spanDays);
  const work = structuredClone(sliced);
  for (const id of s.off) clear(work, id);
  return normalize(pruneTimes(work));
}
