// Trimming a cycle-log record to the end of its dated span (used to make the closed-profile fixtures).

import { addDays, datedSpan, datePart, normalize, timePart, type CycleLog } from "./model-lib.ts";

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
