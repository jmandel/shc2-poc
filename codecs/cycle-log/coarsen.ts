/**
 * coarsen.ts — what an exporting app could choose to send: a coarser grid for
 * sleep, mood, BBT, wearable skin temperature and measured volume. Self-contained
 * (imports only the model), so a browser page can use it without generating the
 * sample personas. Re-exported by sample.ts.
 */
import { MOOD, fromHundredths, isEntryDay, normalize, toHundredths, type CycleLog, type DateMap, type TempDay } from "./model.ts";

export interface CoarsenOptions {
  /** Sleep step in minutes; the model allows any whole minute, so every step rounds. */
  sleepStep?: 15 | 30 | 60;
  /** Mood scale: 7 (unchanged), 5 or 3 points, mapped onto a subset of the 7 model values. */
  moodPoints?: 7 | 5 | 3;
  /** BBT grid in hundredths of the series unit: 1 (0.01, unchanged), 5 (0.05) or 10 (0.1). */
  bbtStep?: 1 | 5 | 10;
  /** Wearable skin temperature grid in hundredths: 1 (0.01, unchanged), 5 (0.05) or 10 (0.1). */
  skinTempStep?: 1 | 5 | 10;
  /** Measured volume grid in mL: 1 (unchanged), 5 or 10. */
  volumeStep?: 1 | 5 | 10;
}

/**
 * Mood mappings (model index 1..7 = very-unpleasant..very-pleasant):
 *  5-point keeps {1,2,4,6,7}: slightly-unpleasant(3) → unpleasant(2), slightly-pleasant(5) → pleasant(6).
 *  3-point keeps {2,4,6}: 1–3 → unpleasant(2), 4 → neutral(4), 5–7 → pleasant(6).
 * Mood values from another code system (escapes) are left unchanged.
 */
export const MOOD_MAP: Record<5 | 3, number[]> = { 5: [1, 2, 2, 4, 6, 6, 7], 3: [2, 2, 2, 4, 6, 6, 6] };

function mapValues<T>(dm: DateMap<T> | null | undefined, f: (v: T) => T): DateMap<T> {
  const out: DateMap<T> = {};
  for (const [date, slot] of Object.entries(dm ?? {})) {
    out[date] = isEntryDay(slot)
      ? (slot as any[]).map((e) => ({ ...e, value: f(e.value) }))
      : f(slot as T);
  }
  return out;
}

function mapTempValues(dm: Record<string, TempDay> | null | undefined, step: number): Record<string, TempDay> {
  const round = (v: number) => fromHundredths(Math.floor(toHundredths(v)! / step + 0.5) * step);
  const out: Record<string, TempDay> = {};
  for (const [date, slot] of Object.entries(dm ?? {})) {
    out[date] = isEntryDay(slot)
      ? (slot as any[]).map((e) => ({ ...e, value: round(e.value) }))
      : round(slot as number);
  }
  return out;
}

/** Rounds to nearest, ties upward. Energy and every other field are unchanged. The result is still a valid model. */
export function coarsen(model: CycleLog, opt: CoarsenOptions): CycleLog {
  const m = normalize(model);
  const round = (v: number, step: number) => Math.floor(v / step + 0.5) * step;
  if (opt.sleepStep) m.sleep = mapValues(m.sleep, (v) => Math.min(1440, round(v, opt.sleepStep!)));
  if (opt.moodPoints && opt.moodPoints !== 7) {
    const map = MOOD_MAP[opt.moodPoints];
    m.mood = mapValues(m.mood, (v) => {
      const i = (MOOD as readonly string[]).indexOf(v);
      return i < 0 ? v : MOOD[map[i] - 1];
    });
  }
  if (m.bbt && opt.bbtStep && opt.bbtStep !== 1) m.bbt = { ...m.bbt, values: mapTempValues(m.bbt.values, opt.bbtStep) };
  if (m.skinTemp && opt.skinTempStep && opt.skinTempStep !== 1) m.skinTemp = { ...m.skinTemp, values: mapTempValues(m.skinTemp.values, opt.skinTempStep) };
  if (opt.volumeStep && opt.volumeStep !== 1) m.volume = mapValues(m.volume, (v) => Math.min(500, round(v, opt.volumeStep!)));
  return normalize(m);
}
