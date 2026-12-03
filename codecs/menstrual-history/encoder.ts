// Menstrual-history compact codec, format version 1: domain model, encoder,
// reference FHIR Bundle builder and Bundle -> model parser.
// Zero dependencies. See FORMAT.md.

export const FORMAT_VERSION = 1;
export const MAX_DAYS = 512;
export const MAX_ENCODED = 4096; // codec ABI v0.1 input limit

export type Flow = "spotting" | "light" | "medium" | "heavy";
export const SYMPTOMS = [
  "cramps",
  "headache",
  "bloating",
  "breastPain",
  "fatigue",
  "moodSwings",
  "lowBackPain",
  "acne",
] as const;
export type Symptom = (typeof SYMPTOMS)[number];
/** 1 = mild, 2 = moderate, 3 = severe */
export type Severity = 1 | 2 | 3;

export interface DayLog {
  date: string; // YYYY-MM-DD
  flow?: Flow;
  symptoms?: Partial<Record<Symptom, Severity>>;
}

export interface DateSpan {
  start: string; // inclusive
  end: string; // inclusive
}

/**
 * One person's menstrual log over [startDate, endDate] (inclusive, 1..512 days).
 * Every day in the range is "tracked" unless it falls in an `untracked` span; on a
 * tracked day, the absence of a DayLog (or of a flow value) means "no bleeding".
 */
export interface MenstrualHistory {
  startDate: string;
  endDate: string;
  untracked: DateSpan[];
  days: DayLog[];
}

// ---------------------------------------------------------------- dates

const EPOCH_MS = Date.UTC(2000, 0, 1);
const DAY_MS = 86_400_000;

export function dayIndex(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`bad date ${date}`);
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const back = new Date(ms).toISOString().slice(0, 10);
  if (back !== date) throw new Error(`bad date ${date}`);
  return Math.round((ms - EPOCH_MS) / DAY_MS);
}

export function dateOf(index: number): string {
  return new Date(EPOCH_MS + index * DAY_MS).toISOString().slice(0, 10);
}

// ------------------------------------------------------------- day arrays

const FLOW_NUM: Record<Flow, number> = { spotting: 1, light: 2, medium: 3, heavy: 4 };
const FLOW_NAME = [undefined, "spotting", "light", "medium", "heavy"] as const;

interface DayArrays {
  start: number;
  n: number;
  tracked: Uint8Array;
  flow: Uint8Array; // 0 none, 1 spotting, 2 light, 3 medium, 4 heavy
  sym: Uint8Array[]; // per symptom, 0 absent, 1..3 severity
}

function toArrays(h: MenstrualHistory): DayArrays {
  const start = dayIndex(h.startDate);
  const n = dayIndex(h.endDate) - start + 1;
  if (start < 0 || start > 0xffff) throw new Error("startDate must be within 2000-01-01..2179-06-06");
  if (n < 1 || n > MAX_DAYS) throw new Error(`range must be 1..${MAX_DAYS} days`);
  const tracked = new Uint8Array(n).fill(1);
  const flow = new Uint8Array(n);
  const sym = SYMPTOMS.map(() => new Uint8Array(n));
  for (const u of h.untracked) {
    const a = dayIndex(u.start) - start;
    const b = dayIndex(u.end) - start;
    if (a < 0 || b >= n || b < a) throw new Error(`bad untracked span ${u.start}..${u.end}`);
    for (let d = a; d <= b; d++) tracked[d] = 0;
  }
  const seen = new Set<number>();
  for (const log of h.days) {
    const d = dayIndex(log.date) - start;
    if (d < 0 || d >= n) throw new Error(`day ${log.date} outside range`);
    if (seen.has(d)) throw new Error(`duplicate day ${log.date}`);
    seen.add(d);
    const hasData = log.flow !== undefined || Object.keys(log.symptoms ?? {}).length > 0;
    if (hasData && !tracked[d]) throw new Error(`data on untracked day ${log.date}`);
    if (log.flow !== undefined) {
      if (!(log.flow in FLOW_NUM)) throw new Error(`bad flow ${log.flow}`);
      flow[d] = FLOW_NUM[log.flow];
    }
    for (const [k, v] of Object.entries(log.symptoms ?? {})) {
      const i = SYMPTOMS.indexOf(k as Symptom);
      if (i < 0) throw new Error(`unknown symptom ${k}`);
      if (v !== 1 && v !== 2 && v !== 3) throw new Error(`bad severity ${v}`);
      sym[i][d] = v;
    }
  }
  return { start, n, tracked, flow, sym };
}

function fromArrays(a: DayArrays): MenstrualHistory {
  const untracked: DateSpan[] = [];
  for (const [s, e] of runsOf((d) => !a.tracked[d], a.n))
    untracked.push({ start: dateOf(a.start + s), end: dateOf(a.start + e) });
  const days: DayLog[] = [];
  for (let d = 0; d < a.n; d++) {
    const log: DayLog = { date: dateOf(a.start + d) };
    if (a.flow[d]) log.flow = FLOW_NAME[a.flow[d]];
    SYMPTOMS.forEach((s, i) => {
      if (a.sym[i][d]) (log.symptoms ??= {})[s] = a.sym[i][d] as Severity;
    });
    if (log.flow || log.symptoms) days.push(log);
  }
  return { startDate: dateOf(a.start), endDate: dateOf(a.start + a.n - 1), untracked, days };
}

/** Canonical form of a model: maximal sorted untracked spans, sorted non-empty day logs. */
export function normalize(h: MenstrualHistory): MenstrualHistory {
  return fromArrays(toArrays(h));
}

/** Maximal runs [start, end] of days where pred holds. */
function runsOf(pred: (d: number) => boolean, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let d = 0; d < n; ) {
    if (!pred(d)) {
      d++;
      continue;
    }
    let e = d;
    while (e + 1 < n && pred(e + 1)) e++;
    out.push([d, e]);
    d = e + 1;
  }
  return out;
}

// ------------------------------------------------------------- bit writer

export interface TraceItem {
  label: string;
  value: number;
  bits: string;
}

class BitWriter {
  bits: number[] = [];
  trace?: TraceItem[];
  private rec(label: string, value: number, from: number) {
    this.trace?.push({ label, value, bits: this.bits.slice(from).join("") });
  }
  u(value: number, n: number, label = "") {
    const from = this.bits.length;
    for (let i = n - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
    if (label) this.rec(label, value, from);
  }
  ue(v: number, label = "") {
    if (!Number.isInteger(v) || v < 0 || v > 131070) throw new Error(`ue out of range: ${v}`);
    const from = this.bits.length;
    const x = v + 1;
    const z = 31 - Math.clz32(x);
    this.u(0, z);
    this.u(x, z + 1);
    if (label) this.rec(label, v, from);
  }
  se(v: number, label = "") {
    const from = this.bits.length;
    this.ue(v > 0 ? 2 * v - 1 : -2 * v);
    if (label) this.rec(label, v, from);
  }
  bytes(prefix: number[]): Uint8Array {
    const out = new Uint8Array(prefix.length + Math.ceil(this.bits.length / 8));
    out.set(prefix);
    this.bits.forEach((b, i) => {
      if (b) out[prefix.length + (i >> 3)] |= 0x80 >> (i & 7);
    });
    return out;
  }
}

/**
 * Cycle-anchored prediction of the next run start after a run starting at p:
 * nearest period start S[i] (ties: earlier), prediction S[i+1] + (p - S[i]).
 */
function anchoredPrediction(S: number[], p: number): number | undefined {
  if (!S.length) return undefined;
  let best = 0;
  for (let i = 1; i < S.length; i++) if (Math.abs(p - S[i]) < Math.abs(p - S[best])) best = i;
  return best + 1 < S.length ? S[best + 1] + (p - S[best]) : undefined;
}

/** Run list: values[d] in 0..3 (0 = not in a run). payload: encode per-day 1..3 values. */
function writeRuns(w: BitWriter, name: string, values: Uint8Array, payload: boolean, anchors?: number[]) {
  const runs = runsOf((d) => values[d] !== 0, values.length);
  w.ue(runs.length, `${name}: run count`);
  let ps = 0, pps = 0, pl = 0, pe = 0;
  runs.forEach(([start, end], k) => {
    const len = end - start + 1;
    const r = `${name}[${k}]`;
    if (k === 0) {
      w.ue(start, `${r} start (day ${start})`);
      w.ue(len - 1, `${r} length-1 (length ${len})`);
    } else {
      const pred = anchors && anchoredPrediction(anchors, ps);
      if (pred !== undefined) w.se(start - pred, `${r} start - anchored prediction ${pred} (day ${start})`);
      else if (k === 1) w.ue(start - (pe + 2), `${r} start - (prev end + 2 = ${pe + 2}) (day ${start})`);
      else w.se(start - (2 * ps - pps), `${r} start - 2nd-order prediction ${2 * ps - pps} (day ${start})`);
      w.se(len - pl, `${r} length - prev length ${pl} (length ${len})`);
    }
    if (payload) {
      for (let j = 0; j < len; j++) {
        const v = values[start + j];
        const pred = k === 0 ? (j === 0 ? 2 : values[start + j - 1]) : values[ps + Math.min(j, pl - 1)];
        const lab = `${r} day ${start + j} value ${v} (predicted ${pred})`;
        if (v === pred) w.u(0, 1, lab);
        else w.u(v === (pred === 3 ? 2 : 3) ? 3 : 2, 2, lab);
      }
    }
    pps = ps;
    ps = start;
    pl = len;
    pe = end;
  });
}

export function encode(h: MenstrualHistory, trace?: TraceItem[]): Uint8Array {
  const a = toArrays(h);
  const w = new BitWriter();
  w.trace = trace;
  w.u(a.start, 16, `start day (${dateOf(a.start)})`);
  w.u(a.n - 1, 9, `day count - 1 (${a.n} days)`);
  writeRuns(w, "untracked", a.tracked.map((t) => (t ? 0 : 1)), false);
  writeRuns(w, "period", a.flow.map((f) => (f >= 2 ? f - 1 : 0)), true);
  const anchors = runsOf((d) => a.flow[d] >= 2, a.n).map(([s]) => s);
  writeRuns(w, "spotting", a.flow.map((f) => (f === 1 ? 1 : 0)), false, anchors);
  a.sym.forEach((s, i) => writeRuns(w, SYMPTOMS[i], s, true, anchors));
  const out = w.bytes([FORMAT_VERSION]);
  // codec ABI v0.1: hosts never pass more than 4096 bytes, so a longer encoding is not representable
  if (out.length > MAX_ENCODED) throw new Error(`encoding is ${out.length} bytes, over the ${MAX_ENCODED}-byte limit`);
  return out;
}

// ---------------------------------------------------- reference FHIR Bundle

const SCT = "http://snomed.info/sct";
const LOINC = "http://loinc.org";
export const FLOW_CS = "https://example.org/fhir/CodeSystem/menstrual-flow";
export const TRACK_CS = "https://example.org/fhir/CodeSystem/menstrual-tracking";
export const CODES = {
  history: { system: LOINC, code: "49033-4" }, // Menstrual History - Reported
  untracked: { system: TRACK_CS, code: "untracked-interval" }, // placeholder
  periodDuration: { system: SCT, code: "161720007" }, // Duration of menstrual flow
  lmp: { system: LOINC, code: "8665-2" }, // Last menstrual period start date
  flow: { system: SCT, code: "364308001" }, // Quantity of menstrual blood loss
};
export const SYMPTOM_SCT: Record<Symptom, string> = {
  cramps: "431416001", // Menstrual cramp
  headache: "25064002", // Headache
  bloating: "116289008", // Abdominal bloating
  breastPain: "53430007", // Pain of breast
  fatigue: "84229001", // Fatigue
  moodSwings: "18963009", // Mood swings
  lowBackPain: "279039007", // Low back pain
  acne: "11381005", // Acne
};
export const SEVERITY_SCT = ["", "255604002", "6736007", "24484000"]; // Mild, Moderate severity, Severe

type Json = any;

export function buildBundle(h: MenstrualHistory): Json {
  const a = toArrays(h);
  const D = (d: number) => dateOf(a.start + d);
  const resources: Json[] = [];
  const obs = (code: { system: string; code: string }, rest: Json) =>
    resources.push({
      resourceType: "Observation",
      status: "final",
      code: { coding: [{ system: code.system, code: code.code }] },
      subject: { reference: "resource:0" },
      ...rest,
    });
  const cc = (system: string, code: string) => ({ coding: [{ system, code }] });

  obs(CODES.history, { effectivePeriod: { start: D(0), end: D(a.n - 1) } });
  for (const [s, e] of runsOf((d) => !a.tracked[d], a.n))
    obs(CODES.untracked, { effectivePeriod: { start: D(s), end: D(e) } });

  const periods = runsOf((d) => a.flow[d] >= 2, a.n);
  for (const [s, e] of periods) {
    if (s > 0 && a.tracked[s - 1] && e + 1 < a.n && a.tracked[e + 1])
      obs(CODES.periodDuration, {
        effectivePeriod: { start: D(s), end: D(e) },
        valueQuantity: { value: e - s + 1, system: "http://unitsofmeasure.org", code: "d" },
      });
  }
  const last = periods.at(-1);
  if (last && last[0] > 0 && a.tracked[last[0] - 1] && a.tracked.subarray(last[0]).every((t) => t === 1))
    obs(CODES.lmp, { effectiveDateTime: D(a.n - 1), valueDateTime: D(last[0]) });

  for (let d = 0; d < a.n; d++) {
    if (a.flow[d]) obs(CODES.flow, { effectiveDateTime: D(d), valueCodeableConcept: cc(FLOW_CS, FLOW_NAME[a.flow[d]]!) });
    SYMPTOMS.forEach((s, i) => {
      const v = a.sym[i][d];
      if (v) obs({ system: SCT, code: SYMPTOM_SCT[s] }, { effectiveDateTime: D(d), valueCodeableConcept: cc(SCT, SEVERITY_SCT[v]) });
    });
  }

  return {
    resourceType: "Bundle",
    type: "collection",
    entry: [{ resourceType: "Patient" }, ...resources].map((resource, i) => ({ fullUrl: `resource:${i}`, resource })),
  };
}

// ----------------------------------------------- Bundle -> model (inverse)

/**
 * Recovers the domain model from a Bundle produced by the decoder. Derived
 * entries (period durations, LMP) are ignored here; tests check them by
 * comparing the whole Bundle with buildBundle().
 */
export function fromBundle(b: Json): MenstrualHistory {
  if (b?.resourceType !== "Bundle" || b.type !== "collection" || !Array.isArray(b.entry)) throw new Error("not a collection Bundle");
  let range: DateSpan | undefined;
  const untracked: DateSpan[] = [];
  const byDate = new Map<string, DayLog>();
  const day = (date: string) => byDate.get(date) ?? byDate.set(date, { date }).get(date)!;
  for (const { resource: r } of b.entry) {
    if (r.resourceType !== "Observation") continue;
    const { system, code } = r.code.coding[0];
    if (system === LOINC && code === CODES.history.code) range = r.effectivePeriod;
    else if (system === TRACK_CS && code === CODES.untracked.code) untracked.push(r.effectivePeriod);
    else if (system === SCT && code === CODES.flow.code) day(r.effectiveDateTime).flow = r.valueCodeableConcept.coding[0].code;
    else {
      const s = SYMPTOMS.find((k) => SYMPTOM_SCT[k] === code && system === SCT);
      if (s) (day(r.effectiveDateTime).symptoms ??= {})[s] = SEVERITY_SCT.indexOf(r.valueCodeableConcept.coding[0].code) as Severity;
    }
  }
  if (!range) throw new Error("no 49033-4 range observation");
  return normalize({ startDate: range.start, endDate: range.end, untracked, days: [...byDate.values()] });
}
