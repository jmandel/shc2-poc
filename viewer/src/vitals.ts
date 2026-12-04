/**
 * vitals.ts — numbers for vital-sign series (any series carrying the vital-signs category or an R4
 * vital-sign code): per numeric part, the median, the range, and the medians of the first and last
 * four weeks with readings, all of them over readings (a day with two readings counts twice). Numbers only: no classification and no thresholds. Works for any series,
 * plain or with components; blood pressure reads systolic/diastolic.
 */
import { median } from "./dates.ts";
import { readingText, type OtherSeries, type ReadingPart } from "./transform.ts";
import { BP_DIASTOLIC, BP_SYSTOLIC, unitLabel } from "./vocab.ts";

export interface PartStats { key: string; label: string; unit: string; n: number; median: number; min: number; max: number; first: number; last: number; decimals: number }

const decimalsOf = (xs: number[]) => Math.max(0, ...xs.map((v) => (String(v).split(".")[1] ?? "").length));
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** The numeric parts of a series: the series itself when it is a plain quantity, else each quantity component. */
export function numericParts(s: OtherSeries): { key: string; label: string; unit: string; get: (v: OtherSeries["values"][number]) => number | null }[] {
  if (s.components) {
    const order = [...s.components].sort((a, b) => rank(a.key) - rank(b.key));
    return order.filter((c) => s.values.some((v) => v.parts?.some((p) => p.key === c.key && p.num != null)))
      .map((c) => ({ key: c.key, label: c.label, unit: c.unit ?? "", get: (v) => v.parts?.find((p) => p.key === c.key)?.num ?? null }));
  }
  if (s.values.length && s.values.every((v) => v.kind === "quantity" && v.num != null)) return [{ key: s.key, label: s.label, unit: s.values[0].unit ?? "", get: (v) => v.num ?? null }];
  return [];
}
/** Systolic before diastolic; other components keep their order. */
const rank = (k: string) => (k === BP_SYSTOLIC ? 0 : k === BP_DIASTOLIC ? 1 : 2);

export function partStats(s: OtherSeries): PartStats[] {
  const dates = [...new Set(s.values.map((v) => v.date))].sort();
  const firstEnd = dates.length ? addWeeks(dates[0], 4) : "", lastStart = dates.length ? addWeeks(dates[dates.length - 1], -4) : "";
  return numericParts(s).map((p) => {
    const xs = s.values.map((v) => ({ d: v.date, x: p.get(v) })).filter((o): o is { d: string; x: number } => o.x != null);
    const all = xs.map((o) => o.x), dec = decimalsOf(all);
    return {
      key: p.key, label: p.label, unit: unitLabel(p.unit), n: all.length, decimals: dec,
      median: round(median(all)!, dec), min: Math.min(...all), max: Math.max(...all),
      first: round(median(xs.filter((o) => o.d < firstEnd).map((o) => o.x))!, dec), last: round(median(xs.filter((o) => o.d > lastStart).map((o) => o.x))!, dec),
    };
  });
}
function addWeeks(date: string, w: number): string {
  const t = Date.parse(date + "T00:00:00Z") + w * 7 * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Values of the parts as a person reads them: "138/88 mmHg" for blood pressure, "72 per minute" otherwise. */
export function partsText(stats: PartStats[], pick: (p: PartStats) => number): string {
  const f = (p: PartStats) => pick(p).toFixed(p.decimals);
  const parts: ReadingPart[] = stats.map((p) => ({ key: p.key, label: p.label, text: `${f(p)} ${p.unit}`.trim(), num: pick(p), unit: p.unit }));
  if (parts.length === 1) return parts[0].text;
  // readingText formats systolic/diastolic with a UCUM unit; the units here are already labels
  const sys = stats.find((p) => p.key === BP_SYSTOLIC), dia = stats.find((p) => p.key === BP_DIASTOLIC);
  if (sys && dia && stats.length === 2 && sys.unit === dia.unit) return `${f(sys)}/${f(dia)} ${sys.unit}`.trim();
  return readingText(parts.map((p) => ({ ...p, unit: undefined })));
}

/** The median reading in words, or "" when the series has no numbers. */
export function vitalMedianText(s: OtherSeries): string {
  const st = partStats(s);
  return st.length ? partsText(st, (p) => p.median) : "";
}

/** How much a series holds: "on 30 days", or "412 readings on 198 days" when some day has more than one. */
export function readingsText(s: OtherSeries): string {
  const days = new Set(s.values.map((v) => v.date)).size, n = s.values.length;
  const pl = (k: number, w: string) => `${k.toLocaleString("en-US")} ${w}${k === 1 ? "" : "s"}`;
  return n === days ? `on ${pl(days, "day")}` : `${pl(n, "reading")} on ${pl(days, "day")}`;
}
