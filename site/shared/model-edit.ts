// Pure model edits for the squeeze lab: take a time span from the end of the dated span, switch categories off,
// drop times of day, drop app labels, and keep one entry a day. No DOM; tested in shared.test.ts.
// Every day is read with dayEntries()/tempDayEntries() (plain or entries form alike) and the result always goes
// through the model's own normalize().

import {
  addDays, datedSpan, dayDiff, dayEntries, normalize, PER_DAY_SERIES, perDaySeries, tempDayEntries, tempDaySlot, timeSecs,
  type CycleLog, type DayEntry, type NormTempEntry,
} from "../../codecs/cycle-log/model.ts";
import { BLEEDING } from "../../codecs/cycle-log/vocab.ts";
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

const anyInMap = (map: Record<string, unknown> | undefined | null, set = false) =>
  Object.values(map ?? {}).some((v) => dayEntries(v, set).length > 0);
const anyInTempMap = (map: Record<string, unknown> | undefined | null) =>
  Object.values(map ?? {}).some((v) => tempDayEntries(v).length > 0);

/** True when the model records anything in this category. */
export function hasData(m: CycleLog, id: ToggleId): boolean {
  const daily = DAILY[id];
  if (daily) return daily.some((k) => anyInMap(m[k] as Record<string, unknown> | null | undefined));
  switch (id) {
    case "symptoms": return anyInMap(m.symptoms, true);
    case "medications": return anyInMap(m.medications, true);
    case "bbt": return !!m.bbt && anyInTempMap(m.bbt.values);
    case "skinTemp": return !!m.skinTemp && anyInTempMap(m.skinTemp.values);
    case "context": return (m.intervals ?? []).length > 0 || (m.procedures ?? []).length > 0;
    case "conditions": return (m.conditions ?? []).length > 0;
    case "answers": return (m.answers ?? []).length > 0;
    case "custom": return (m.custom ?? []).length > 0;
    case "source": return m.source != null;
    case "identity": return m.patient != null;
  }
  return false;
}

/** Removes every fact in a category. */
export function clear(m: CycleLog, id: ToggleId): void {
  const daily = DAILY[id];
  if (daily) { for (const k of daily) (m as any)[k] = {}; return; }
  switch (id) {
    case "symptoms": m.symptoms = {}; break;
    case "medications": m.medications = {}; break;
    case "bbt": m.bbt = null; break;
    case "skinTemp": m.skinTemp = null; break;
    case "context": m.intervals = []; m.procedures = []; break;
    case "conditions": m.conditions = []; break;
    case "answers": m.answers = []; break;
    case "custom": m.custom = []; break;
    case "source": m.source = null; break;
    case "identity": m.patient = null; break;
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
  const cutMap = (map: Record<string, any> | null | undefined): Record<string, any> => {
    const res: Record<string, any> = {};
    for (const [date, slot] of Object.entries(map ?? {})) if (date >= cutStart) res[date] = slot;
    return res;
  };
  const out: CycleLog = {
    ...m,
    bleeding: cutMap(m.bleeding),
    volume: cutMap(m.volume),
    pain: cutMap(m.pain),
    symptoms: cutMap(m.symptoms),
    bbt: m.bbt ? { ...m.bbt, values: cutMap(m.bbt.values) } : null,
    skinTemp: m.skinTemp ? { ...m.skinTemp, values: cutMap(m.skinTemp.values) } : null,
    answers: (m.answers ?? []).filter((x) => x.date >= cutStart).map((x) => ({ ...x })),
    mucus: cutMap(m.mucus),
    ovulationTest: cutMap(m.ovulationTest),
    progesteroneTest: cutMap(m.progesteroneTest),
    pregnancyTest: cutMap(m.pregnancyTest),
    sex: cutMap(m.sex),
    mood: cutMap(m.mood),
    energy: cutMap(m.energy),
    sleep: cutMap(m.sleep),
    pill: cutMap(m.pill),
    medications: cutMap(m.medications),
    intervals: (m.intervals ?? [])
      .filter((x) => x.end >= cutStart)
      .map((x) => ({ ...x, start: x.start < cutStart ? cutStart : x.start })),
    procedures: (m.procedures ?? []).map((x) => ({ ...x })),
    custom: (m.custom ?? []).map((c) => ({ ...c, values: cutMap(c.values) }) as typeof c),
    labels: { ...(m.labels ?? {}) },
  };
  return normalize(pruneTimes(out));
}

/**
 * A procedure keeps its time only when its date is full precision (YYYY-MM-DD) and on or after the
 * model's earliest dated entry (if any). Changes `m` and returns it.
 */
export function pruneTimes(m: CycleLog): CycleLog {
  const sp = datedSpan(m);
  m.procedures = (m.procedures ?? []).map((p) => {
    if (p.time == null) return p;
    const keep = p.date.length === 10 && (!sp || (p.date >= sp.start && p.date <= sp.end));
    if (keep) return p;
    const { time: _t, ...rest } = p;
    return rest;
  });
  return m;
}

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

/** Rewrites every per-day series date by date (built-ins and custom series); `f` gets and returns the day's entries. */
export function eachDay(m: CycleLog, f: (name: string, set: boolean, es: DayEntry[]) => DayEntry[]): void {
  for (const s of perDaySeries(m)) {
    const isTemp = s.name === "bbt" || s.name === "skinTemp";
    const isReading = (m.custom ?? []).some((c) => c.code === s.name && c.shape === "components");
    const nextMap: Record<string, any> = {};
    for (const [date, slot] of Object.entries(s.map)) {
      if (isTemp) {
        const es = tempDayEntries(slot);
        if (!es.length) continue;
        const next = f(s.name, false, es as unknown as DayEntry[]) as unknown as NormTempEntry[];
        const nextSlot = tempDaySlot(next);
        if (nextSlot != null) nextMap[date] = nextSlot;
      } else {
        const es = dayEntries(slot, s.set);
        if (!es.length) continue;
        const next = tidy(f(s.name, s.set, es), isReading);
        if (next.length) nextMap[date] = next.map((e) => (e.time == null ? { value: e.value } : { value: e.value, time: e.time }));
      }
    }
    if (isTemp) { const x = (m as any)[s.name]; if (x) x.values = nextMap; }
    else if ((PER_DAY_SERIES as readonly string[]).includes(s.name)) (m as any)[s.name] = nextMap;
    else { const c = (m.custom ?? []).find((x) => x.code === s.name); if (c) (c as any).values = nextMap; }
  }
}

/** Times of day on the card: strictly omission-only (as recorded, or dropped — each entry keeps its day). */
export type TimesSetting = "keep" | "drop";
export function applyTimes(model: CycleLog, setting: TimesSetting): CycleLog {
  if (setting === "keep") return model;
  const m = structuredClone(model);
  eachDay(m, (_n, _s, es) => es.map((e) => ({ ...e, time: null })));
  m.answers = (m.answers ?? []).map((a) => { const { time: _t, ...rest } = a; return rest; });
  m.procedures = (m.procedures ?? []).map((p) => { const { time: _t, ...rest } = p; return rest; });
  return normalize(m);
}
export const dropTimes = (model: CycleLog): CycleLog => applyTimes(model, "drop");

/** Drops all app display labels (codes remain as recorded). */
export function dropLabels(model: CycleLog): CycleLog {
  const m = structuredClone(model);
  m.labels = {};
  return normalize(m);
}

/**
 * One entry a day for every series: for bleeding the day's heaviest entry, for any other single-valued series
 * the latest (by time; an entry without a time counts as earliest), and for a set series each item once (its
 * latest occurrence). The entry keeps its time.
 */
export function oneEntryADay(model: CycleLog): CycleLog {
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
export function multiEntryDays(m: CycleLog): number {
  let n = 0;
  for (const s of perDaySeries(m)) {
    const isTemp = s.name === "bbt" || s.name === "skinTemp";
    for (const slot of Object.values(s.map)) {
      const es = isTemp ? tempDayEntries(slot) : dayEntries(slot, s.set);
      if (s.set ? new Set(es.map((e) => JSON.stringify(e.value))).size < es.length : es.length > 1) n++;
    }
  }
  return n;
}
/** Whether any entry, answer or procedure carries a time of day. */
export function hasTimes(m: CycleLog): boolean {
  return perDaySeries(m).some((s) => {
    const isTemp = s.name === "bbt" || s.name === "skinTemp";
    return Object.values(s.map).some((slot) => (isTemp ? tempDayEntries(slot) : dayEntries(slot, s.set)).some((e) => e.time != null));
  }) || (m.answers ?? []).some((a) => a.time != null) || (m.procedures ?? []).some((p) => p.time != null);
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
