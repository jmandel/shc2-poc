// Where each byte of a card comes from, by cumulative cost. No DOM; tested in shared.test.ts.
//
// The codec input is the output of one range coder, so no byte belongs to one field exactly. Each
// coded symbol from the trace (cy_trace) is placed on the bit axis at its cumulative cost; the axis is
// scaled so the symbols fill the input bytes exactly (the coder's termination adds or saves a few
// bits, see reconcile in trace.ts). A byte is attributed to the category holding most of its 8 bits.
// Costs are in 1/256 bit, as in the trace.

import type { Trace, TraceSymbol } from "./trace.ts";

/** Length of a hash-addressed codec reference (`0x00 || 32 B SHA-256`). */
export const HASH_CODEC_REF_BYTES = 33;

/** One symbol's share of one byte, in the symbol's own cost units (1/256 bit). */
export interface Share { i: number; cost256: number }
export interface ByteInfo {
  /** offset in the card: 0..codecRefBytes-1 is the codec reference, codecRefBytes.. the codec input */
  offset: number;
  /** category holding most of the byte's bits; "reference" for the leading codec-reference bytes */
  cat: string;
  /** every symbol overlapping the byte, in coding order */
  shares: Share[];
  /** first and last day the overlapping symbols cover (day-based symbols only) */
  days: [number, number] | null;
}
export interface Run { cat: string; from: number; to: number }
export interface ByteMap { bytes: ByteInfo[]; runs: Run[]; scale: number; symbolBits256: number; inputBits256: number; poolBytes: number; codecRefBytes: number }

/**
 * `checkBytes`: the card's check after the codec input (src/card.ts); labelled "check", outside the scaling.
 * `codecRefBytes`: length of the leading codec reference (33 for hash-addressed `0x00 || 32 B SHA-256`, 1 for registered ids 1..127).
 */
export function byteMap(t: Trace, inputBytes: number, checkBytes = 0, codecRefBytes = HASH_CODEC_REF_BYTES): ByteMap {
  const rawPoolBytes = (t as Trace & { poolBytes?: number }).poolBytes ?? 0;
  const hasPoolSym = rawPoolBytes > 0 && t.symbols[0]?.cat === "stringPool" && rawPoolBytes <= inputBytes;
  const poolBytes = hasPoolSym ? rawPoolBytes : 0;
  const rcStartSym = hasPoolSym ? 1 : 0;
  const symbolBits256 = t.symbols.reduce((a, s) => a + s.cost, 0);
  const inputBits256 = inputBytes * 2048;
  const rcSymbolBits256 = t.symbols.slice(rcStartSym).reduce((a, s) => a + s.cost, 0);
  const rcInputBytes = inputBytes - poolBytes;
  const rcInputBits256 = rcInputBytes * 2048;
  const scale = rcSymbolBits256 > 0 ? rcInputBits256 / rcSymbolBits256 : 1;
  const bytes: ByteInfo[] = [];
  for (let r = 0; r < codecRefBytes; r++) {
    bytes.push({ offset: r, cat: "reference", shares: [], days: null });
  }
  for (let p = 0; p < poolBytes; p++) {
    bytes.push({ offset: codecRefBytes + p, cat: "stringPool", shares: [{ i: 0, cost256: 2048 }], days: null });
  }
  let k = rcStartSym, at = 0; // symbol index and its start on the scaled range-coder axis
  for (let j = 0; j < rcInputBytes; j++) {
    const lo = j * 2048, hi = lo + 2048;
    const shares: Share[] = [];
    const byCat = new Map<string, number>();
    let d0 = Infinity, d1 = -Infinity;
    // skip symbols that end before this byte
    while (k < t.symbols.length && (t.symbols[k]!.cost > 0 ? at + t.symbols[k]!.cost * scale <= lo : at < lo)) { at += t.symbols[k]!.cost * scale; k++; }
    let kk = k, a = at;
    while (kk < t.symbols.length && a < hi) {
      const s = t.symbols[kk]!;
      const b = a + s.cost * scale;
      const ov = Math.max(0, Math.min(b, hi) - Math.max(a, lo));
      // zero-cost symbols sitting inside this byte belong to it too
      if (ov > 0 || (s.cost === 0 && a >= lo && a < hi)) {
        shares.push({ i: kk, cost256: ov / scale });
        byCat.set(s.cat, (byCat.get(s.cat) ?? 0) + ov);
        if (s.day >= 0) { d0 = Math.min(d0, s.day); d1 = Math.max(d1, s.day + (s.days ?? 1) - 1); }
      }
      if (b > hi) break;
      a = b; kk++;
    }
    const cat = [...byCat.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? (shares.length ? t.symbols[shares[0]!.i]!.cat : "termination");
    bytes.push({ offset: codecRefBytes + poolBytes + j, cat, shares, days: d0 <= d1 ? [d0, d1] : null });
  }
  for (let k = 0; k < checkBytes; k++) bytes.push({ offset: codecRefBytes + inputBytes + k, cat: "check", shares: [], days: null });
  const runs: Run[] = [];
  for (const b of bytes) {
    const last = runs[runs.length - 1];
    if (last && last.cat === b.cat) last.to = b.offset;
    else runs.push({ cat: b.cat, from: b.offset, to: b.offset });
  }
  return { bytes, runs, scale, symbolBits256, inputBits256, poolBytes, codecRefBytes };
}

/** A byte's overlapping symbols for display: long stretches of cheap symbols folded into one line. */
export type ShareLine =
  | { kind: "one"; s: TraceSymbol; i: number; inByte256: number }
  | { kind: "run"; first: TraceSymbol; last: TraceSymbol; count: number; total256: number; inByte256: number; label: string };

/** Symbols cheaper than this (1/256 bit) are folded when at least `minRun` follow one another. */
export function shareLines(t: Trace, shares: Share[], cheap256 = 64, minRun = 3): ShareLine[] {
  const out: ShareLine[] = [];
  let i = 0;
  while (i < shares.length) {
    let j = i;
    const cat = t.symbols[shares[i]!.i]!.cat;
    while (j < shares.length && t.symbols[shares[j]!.i]!.cost < cheap256 && t.symbols[shares[j]!.i]!.cat === cat) j++;
    if (j - i >= minRun) {
      const syms = shares.slice(i, j).map((x) => t.symbols[x.i]!);
      const values = new Set(syms.map((s) => valueOf(s.what)));
      out.push({
        kind: "run", first: syms[0]!, last: syms[syms.length - 1]!, count: syms.length,
        total256: syms.reduce((a, s) => a + s.cost, 0), inByte256: shares.slice(i, j).reduce((a, x) => a + x.cost256, 0),
        label: values.size === 1 ? [...values][0]! : `${values.size} different values`,
      });
      i = j;
    } else {
      out.push({ kind: "one", s: t.symbols[shares[i]!.i]!, i: shares[i]!.i, inByte256: shares[i]!.cost256 });
      i++;
    }
  }
  return out;
}

/** "day 207 bleeding: no-bleeding (period day 11, …)" -> "bleeding: no-bleeding". */
export function valueOf(what: string): string {
  return what.replace(/^days? \d+(–\d+)? /, "").replace(/\s*\(.*\)\s*$/, "").replace(/;.*$/, "");
}
