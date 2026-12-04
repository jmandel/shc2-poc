/**
 * plan.ts — fit a cycle-year model into a target size by named, ordered degradation steps.
 *
 *   plan(model, target, hints?, run?) → { plan, frontier, model, card, version, met, report, ... }
 *   apply(model, steps)               → the reduced model (deterministic, replayable from the step list)
 *   explain(result) / explainRows(result) → the plan as text, or as rows of data
 *
 * Every candidate step is measured by really encoding the reduced model with the codec,
 * never estimated. The default chooser is greedy: among the candidates that save bytes, take
 * the lowest loss class; within it the most bytes saved per loss unit (class 5: the least
 * important part first, steps.ts PRIORITY). The plan is the shortest prefix that meets the
 * target; the search carries on to the smallest reachable card for the frontier, so a caller
 * or a UI can pick another point.
 *
 * The codec is a dependency: pass a compiled WebAssembly.Module or an encode function in
 * `run.codec`. Without one, plan() loads cycle-year.wasm through codec-host.ts (Bun).
 *
 * What the receiver learns. apply() sets the model's `reduced` flag (Bundle tag SUBSETTED)
 * as soon as any step that loses something (class 1 or higher) is applied; class 0 steps
 * alone do not set it. The flag is all the card says: the step list, the frontier and the
 * "what is lost" texts are the sender's record of what was done and never travel with the card.
 */
import { normalize, type CycleYear } from "../model.ts";
import { qrDataCapacityBits, qrSegmentsBitLength, type QrEcLevel } from "../../../src/qr.ts";
import { SCHEME, VIEWER } from "../../../src/transport.ts";
import { LOSS_CLASSES, applyStep, approvalOf, candidates, effectOf, effectiveSteps, sameGrid, stepId, stepRefusal, type LossClass, type RankedStep, type Step, type StepHints } from "./steps.ts";

/* ------------------------------------------------------------------ */
/* Targets                                                             */
/* ------------------------------------------------------------------ */

export type Form = "bare" | "viewer";
/** A byte budget for the whole card, or a QR symbol: version, error-correction level, and form (bare "shc2:/" or with the viewer link). */
export type Target = { bytes: number } | { version: number; level?: QrEcLevel; form?: Form };
/** Bytes a card adds around the codec input: the 1-byte codec reference and the 2-byte check (src/card.ts pack()). */
export const CARD_OVERHEAD = 3;

const TAIL_DIGITS = [0, 3, 5, 8, 10, 13, 15];
const digitCount = (n: number) => Math.floor(n / 7) * 17 + TAIL_DIGITS[n % 7];
const prefixFor = (form: Form) => (form === "viewer" ? VIEWER + SCHEME : SCHEME);
function fits(n: number, version: number, level: QrEcLevel, form: Form) {
  return qrSegmentsBitLength([{ mode: "byte", data: prefixFor(form) }, { mode: "numeric", data: "0".repeat(digitCount(n)) }], version) <= qrDataCapacityBits(version, level);
}
/** The most card bytes (codec reference and check included) a QR symbol holds. */
export function capacity(version: number, level: QrEcLevel = "L", form: Form = "bare"): number {
  let lo = 0, hi = 4096;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(mid, version, level, form)) lo = mid; else hi = mid - 1; }
  return lo;
}
/** The smallest QR version that holds a card of n bytes, or null. */
export function versionFor(n: number, level: QrEcLevel = "L", form: Form = "bare"): number | null {
  for (let v = 1; v <= 40; v++) if (fits(n, v, level, form)) return v;
  return null;
}
export const targetBytes = (t: Target) => ("bytes" in t ? t.bytes : capacity(t.version, t.level ?? "L", t.form ?? "bare"));
const qrOf = (t: Target): { level: QrEcLevel; form: Form } => ("bytes" in t ? { level: "L", form: "bare" } : { level: t.level ?? "L", form: t.form ?? "bare" });
/** "v22-L" or "22-L" → a target; "--viewer" chooses the form. */
export function parseTarget(s: string, form: Form = "bare"): Target {
  const m = /^v?(\d{1,2})-?([LMQH])?$/i.exec(s.trim());
  if (m) return { version: +m[1], level: (m[2]?.toUpperCase() ?? "L") as QrEcLevel, form };
  if (/^\d+$/.test(s)) return { bytes: +s };
  throw new Error(`target "${s}": expected a byte count or a version like v22-L`);
}

/* ------------------------------------------------------------------ */
/* The codec                                                           */
/* ------------------------------------------------------------------ */

/** Model JSON → the codec input (the card without its 3 bytes of reference and check); throws when the codec refuses. */
export type Encoder = (modelJson: string) => Uint8Array;
/** A compiled cycle-year module (shc_encode is used) or an encode function. */
export type Codec = WebAssembly.Module | Encoder;

const textEncoder = new TextEncoder();
/** An encoder over a module, as CODEC-ABI.md: a fresh instance per call, input through shc_alloc, a 12-byte result record. */
export function moduleEncoder(mod: WebAssembly.Module): Encoder {
  return (json) => {
    const ex = new WebAssembly.Instance(mod, {}).exports as any;
    const input = textEncoder.encode(json);
    const ptr = ex.shc_alloc(input.length) >>> 0;
    if (ptr === 0) throw new Error("shc_alloc failed");
    new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
    const rec = ex.shc_encode(ptr, input.length) >>> 0;
    const dv = new DataView(ex.memory.buffer);
    const status = dv.getInt32(rec, true), out = dv.getUint32(rec + 4, true), len = dv.getUint32(rec + 8, true);
    const bytes = new Uint8Array(ex.memory.buffer, out, len).slice();
    if (status) throw new Error(`encoder refused the model: ${new TextDecoder().decode(bytes)}`);
    return bytes;
  };
}
let DEFAULT: Encoder | null = null;
/** The encoder for a codec, or the default (cycle-year.wasm via codec-host.ts, which needs Bun). */
async function encoderFor(codec?: Codec): Promise<Encoder> {
  if (typeof codec === "function") return codec;
  if (codec) return moduleEncoder(codec);
  if (!DEFAULT) { const host = await import("../codec-host.ts"); DEFAULT = moduleEncoder(await host.load(host.MODULE)); }
  return DEFAULT;
}

/** Encoded sizes by (codec, model) across calls: a page that replans on every change encodes most models once. */
const CACHE = new Map<string, number>();
const CACHE_MAX = 20000;
const codecIds = new WeakMap<object, number>();
let nextCodecId = 1;
/** FNV-1a over the UTF-16 code units, 2 × 32 bits, plus the length: a cache key, not a security property. */
function hash(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13); }
  return `${s.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}
/** Card bytes for a model (codec input + CARD_OVERHEAD), by encoding it; cached. */
export function cardBytesWith(enc: Encoder, m: CycleYear, stats?: { encodes: number; hits: number }, normalized = false): number {
  let id = codecIds.get(enc);
  if (id == null) { id = nextCodecId++; codecIds.set(enc, id); }
  const json = JSON.stringify(normalized ? m : normalize(m));
  const k = `${id}/${hash(json)}`;
  const hit = CACHE.get(k);
  if (hit != null) { if (stats) stats.hits++; return hit; }
  const n = enc(json).length + CARD_OVERHEAD;
  if (stats) stats.encodes++;
  if (CACHE.size >= CACHE_MAX) CACHE.delete(CACHE.keys().next().value!);
  CACHE.set(k, n);
  return n;
}
/** Card bytes for a model with any codec (a module, an encoder, or the default). */
export async function cardBytes(m: CycleYear, codec?: Codec): Promise<number> {
  return cardBytesWith(await encoderFor(codec), m);
}

/* ------------------------------------------------------------------ */
/* apply                                                               */
/* ------------------------------------------------------------------ */

/** Steps that lose nothing (class 0) and so do not make a card "reduced". */
export const lossless = (s: Step) => s.kind === "labels" && s.scope === "redundant";
/**
 * Apply steps in order. Any step of class 1 or higher sets `reduced`; an already reduced model stays
 * reduced. A plan with an option the owner has not approved (steps.ts APPROVED_STEPS) is refused whole,
 * before anything is applied, unless `experimental` (measurement only; the fit page does not pass it).
 */
export function apply(model: CycleYear, steps: Step[], opts: { experimental?: boolean } = {}): CycleYear {
  const refused = steps.map((s) => stepRefusal(s, opts)).filter((x): x is string => !!x);
  if (refused.length) throw new Error(`plan refused: ${refused.join("; ")}`);
  let m = normalize(model);
  for (const s of effectiveSteps(steps)) m = applyStep(m, s, opts);
  return markReduced(m, steps);
}
/** `m` is normalized (applyStep's output), so setting the flag keeps it canonical. */
const markReduced = (m: CycleYear, steps: Step[]): CycleYear => (steps.some((s) => !lossless(s)) && !m.reduced ? { ...m, reduced: true } : m);

/* ------------------------------------------------------------------ */
/* plan                                                                */
/* ------------------------------------------------------------------ */

/** A measured candidate. `fresh`: measured on the current state (else the saving carried over from an earlier round, for a step whose part was not touched since). */
export interface Measured extends RankedStep { before: number; bytes: number; saved: number; fresh: boolean }
export interface Point {
  bytes: number;
  version: number | null;
  maxClass: LossClass | -1;
  loss: number;
  steps: Measured[];
  /** The reduced model at this point (with run.pointModels; else pointModel(result, i)). */
  model?: CycleYear;
}
export interface ChooseContext { model: CycleYear; bytes: number; target: number; applied: Measured[] }
export interface PlanHints extends StepHints {
  /** Consider shortening the window (class 6) before omitting series (class 5). */
  preferWindowOverSeries?: boolean;
  /** Execute these steps as given (no search); the target is only checked. */
  steps?: Step[];
  /** Choose the next step from the measured candidates (null stops). Replaces the default heuristic; every candidate is then measured fresh. */
  choose?: (candidates: Measured[], ctx: ChooseContext) => Measured | null;
  /** Compute the frontier down to the smallest reachable card (default true); false stops at the target. */
  frontier?: boolean;
}
export interface Progress {
  /** Rounds of the search done (steps chosen). */
  round: number;
  /** Card bytes after the last chosen step. */
  bytes: number;
  /** The target is met by a point found so far. */
  met: boolean;
  /** The newest frontier point, when this round added one. */
  point?: Point;
  encodes: number;
  cacheHits: number;
}
export interface PlanRun {
  /** The codec (a compiled module or an encode function); default: cycle-year.wasm through codec-host.ts. */
  codec?: Codec;
  /** Called after every round (and once at the start). */
  onProgress?: (p: Progress) => void;
  /** Aborting rejects plan() with signal.reason (an AbortError). */
  signal?: AbortSignal;
  /** Returning true stops the search; plan() resolves with what it has (result.stopped). */
  shouldStop?: () => boolean;
  /** Put the reduced model on every frontier point. */
  pointModels?: boolean;
  /** Leave `rounds` out of the result. */
  compact?: boolean;
  /** Measure every candidate on every round instead of carrying savings over for untouched parts (slower; the reference behaviour). */
  exhaustive?: boolean;
}
export interface PlanResult {
  target: number;
  qr: { level: QrEcLevel; form: Form };
  met: boolean;
  /** The search was stopped by run.shouldStop before it finished. */
  stopped: boolean;
  plan: Measured[];
  frontier: Point[];
  /** The input, normalized (the base every point's steps apply to). */
  original: CycleYear;
  model: CycleYear;
  card: number;
  version: number | null;
  report: string[];
  stats: { encodes: number; cacheHits: number; ms: number };
  /** Every round of the search: the candidates and the one chosen (absent with run.compact). */
  rounds?: { chosen: string; candidates: { id: string; lossClass: LossClass; loss: number; bytes: number; saved: number; fresh: boolean }[] }[];
}

/** The default chooser: lowest loss class that saves bytes; within it most bytes per loss unit (class 5: the priority order). */
export function greedy(cands: Measured[], ctx: ChooseContext, hints: PlanHints = {}): Measured | null {
  void ctx;
  const helpful = cands.filter((c) => c.saved > 0);
  if (!helpful.length) return null;
  const eff = (c: Measured) => (c.lossClass === 6 && hints.preferWindowOverSeries ? 4.5 : c.lossClass);
  const min = Math.min(...helpful.map(eff));
  const pool = helpful.filter((c) => eff(c) === min);
  const score = (c: Measured) => (min === 5 ? -c.loss : c.saved / Math.max(c.loss, 1e-9));
  return pool.sort((a, b) => score(b) - score(a) || b.saved - a.saved || (a.id < b.id ? -1 : 1))[0];
}

/** Steps that change more than their own part: a saving measured before them is not carried over. */
const global = (s: Step) => s.kind === "window" || s.kind === "history" || (s.kind === "times" && s.scope === "all") || (s.kind === "labels" && (s.scope === "other" || s.scope === "redundant"));
const abortError = (signal: AbortSignal) => signal.reason ?? Object.assign(new Error("plan aborted"), { name: "AbortError" });
const yieldToEvents = () => new Promise<void>((r) => setTimeout(r, 0));

export async function plan(model: CycleYear, target: Target, hints: PlanHints = {}, run: PlanRun = {}): Promise<PlanResult> {
  const t0 = performance.now();
  const enc = await encoderFor(run.codec);
  const stats = { encodes: 0, hits: 0 };
  const original = normalize(model);
  const limit = targetBytes(target), qr = qrOf(target);
  const interactive = !!(run.onProgress || run.signal || run.shouldStop);
  const check = () => { if (run.signal?.aborted) throw abortError(run.signal); };
  /** Card bytes of a state reached by `steps` (the flag set as apply() would set it). */
  const measure = (state: CycleYear, steps: Step[]) => cardBytesWith(enc, markReduced(state, steps), stats, true);
  const point = (bytes: number, steps: Measured[], state: CycleYear): Point => ({
    bytes, version: versionFor(bytes, qr.level, qr.form), maxClass: steps.reduce((a, s) => Math.max(a, s.lossClass), -1) as LossClass | -1,
    loss: steps.reduce((a, s) => a + s.loss, 0), steps: [...steps], ...(run.pointModels ? { model: markReduced(state, steps) } : {}),
  });
  check();
  const start = measure(original, []);
  const path: Point[] = [point(start, [], original)];
  const applied: Measured[] = [];
  const rounds: NonNullable<PlanResult["rounds"]> = [];
  const progress = (p?: Point) => run.onProgress?.({ round: applied.length, bytes, met: path.some((x) => x.bytes <= limit), ...(p ? { point: p } : {}), encodes: stats.encodes, cacheHits: stats.hits });
  let state = original, bytes = start, stopped = false;
  progress(path[0]);

  if (hints.steps) {
    const refused = hints.steps.map((s) => stepRefusal(s)).filter((x): x is string => !!x);
    if (refused.length) throw new Error(`plan refused: ${refused.join("; ")}`);
    for (const s of hints.steps) {
      check();
      const ranked = candidates(state, {}).find((c) => c.id === stepId(s)) ?? { ...s, id: stepId(s), lossClass: 5 as LossClass, loss: 0, lost: "(not offered for this card; applied as given)", effect: effectOf(s), approval: approvalOf(s) };
      const reduced = applied.some((x) => sameGrid(x, s)) ? apply(original, [...applied, s]) : applyStep(state, s);
      const after = measure(reduced, [...applied, s]);
      applied.push({ ...ranked, before: bytes, bytes: after, saved: bytes - after, fresh: true });
      state = reduced; bytes = after;
      path.push(point(bytes, applied, state)); progress(path[path.length - 1]);
    }
  } else {
    const wantFrontier = hints.frontier !== false;
    const exhaustive = run.exhaustive || !!hints.choose;
    /** Savings measured in earlier rounds, by step id, with the part they belong to. */
    let carried = new Map<string, number>();
    for (let guard = 0; guard < 400; guard++) {
      if (!wantFrontier && bytes <= limit) break;
      if (run.shouldStop?.()) { stopped = true; break; }
      check();
      if (interactive) { await yieldToEvents(); check(); }
      const reducedOf = new Map<string, CycleYear>();
      const fresh = (c: RankedStep): Measured => {
        // a coarser rung on a part already rounded replaces the earlier rung: it is applied to the recorded values
        const reduced = applied.some((a) => sameGrid(a, c)) ? apply(original, [...applied, c]) : applyStep(state, c);
        reducedOf.set(c.id, reduced);
        const after = measure(reduced, [...applied, c]);
        return { ...c, before: bytes, bytes: after, saved: bytes - after, fresh: true };
      };
      const cands: Measured[] = candidates(state, hints).map((c) => {
        const old = carried.get(c.id);
        return !exhaustive && old != null ? { ...c, before: bytes, bytes: bytes - old, saved: old, fresh: false } : fresh(c);
      });
      const ctx = () => ({ model: state, bytes, target: limit, applied: [...applied] });
      let pick: Measured | null;
      if (hints.choose) pick = hints.choose(cands, ctx());
      else {
        // lazy greedy: a carried-over saving is re-measured before it is taken, and so is every lower-class
        // candidate whose carried saving says it does not help; the class rule holds on fresh values
        for (;;) {
          pick = greedy(cands, ctx(), hints);
          const stale = cands.filter((c) => !c.fresh && (c === pick || (pick && c.lossClass < pick.lossClass && c.saved <= 0) || (!pick && c.saved <= 0)));
          if (!stale.length) break;
          for (const c of stale) cands[cands.indexOf(c)] = fresh(c);
          check();
        }
      }
      if (!pick) break;
      if (!run.compact) rounds.push({ chosen: pick.id, candidates: cands.map(({ id, lossClass, loss, bytes, saved, fresh }) => ({ id, lossClass, loss, bytes, saved, fresh })) });
      applied.push(pick); state = reducedOf.get(pick.id) ?? applyStep(state, pick); bytes = pick.bytes;
      // carry savings over to the next round for steps on parts this step did not touch
      carried = new Map();
      if (!global(pick)) for (const c of cands) if (c.id !== pick.id && c.scope !== pick.scope && !global(c)) carried.set(c.id, c.saved);
      path.push(point(bytes, applied, state)); progress(path[path.length - 1]);
    }
  }
  // the frontier keeps the points smaller than every point before them (a step that grew the card is only a means to a later point)
  const frontier: Point[] = [];
  for (const p of path) if (hints.steps || !frontier.length || p.bytes < frontier[frontier.length - 1].bytes) frontier.push(p);
  // the plan: the shortest prefix that meets the target, else the smallest reachable card
  const firstFit = frontier.findIndex((p) => p.bytes <= limit);
  const chosen = hints.steps ? frontier[frontier.length - 1] : firstFit >= 0 ? frontier[firstFit] : frontier[frontier.length - 1];
  const met = chosen.bytes <= limit;
  const out = chosen.model ?? apply(original, chosen.steps);
  const report: string[] = [];
  report.push(met ? `fits: ${chosen.bytes} of ${limit} card bytes after ${chosen.steps.length} step(s)` : `UNREACHABLE: the smallest card reachable with these hints is ${frontier[frontier.length - 1].bytes} bytes (target ${limit})`);
  if (stopped) report.push("stopped before the search finished: the frontier is partial");
  const cov = (m: CycleYear) => new Set((m.coverage ?? []).map((c) => JSON.stringify(c)));
  const before = cov(original), after = cov(out);
  const lostCov = [...before].filter((c) => !after.has(c)), newCov = [...after].filter((c) => !before.has(c));
  if (lostCov.length) report.push(`completeness statements removed or narrowed: ${lostCov.map(fmtCov).join("; ")}${newCov.length ? `; now: ${newCov.map(fmtCov).join("; ")}` : ""}`);
  if (chosen.steps.some((s) => !lossless(s))) report.push("the card says only that it was reduced (Bundle tag SUBSETTED); the steps are the sender's record and do not travel with it");
  else if (original.reduced) report.push("the card is marked reduced already (the lift lost information, or the input was tagged SUBSETTED); no step here lost more");
  else if (chosen.steps.length) report.push("no step lost anything: the card is not marked reduced");
  return {
    target: limit, qr, met, stopped, plan: chosen.steps, frontier, original, model: out, card: chosen.bytes, version: versionFor(chosen.bytes, qr.level, qr.form), report,
    stats: { encodes: stats.encodes, cacheHits: stats.hits, ms: performance.now() - t0 },
    ...(run.compact ? {} : { rounds }),
  };
}
const fmtCov = (s: string) => { const c = JSON.parse(s); return `${c.series} ${c.status} days ${c.start}–${c.end}`; };

/** The reduced model at frontier point i (the stored one, or by applying its steps). */
export const pointModel = (r: PlanResult, i: number): CycleYear => r.frontier[i].model ?? apply(r.original, r.frontier[i].steps);

/* ------------------------------------------------------------------ */
/* explain                                                             */
/* ------------------------------------------------------------------ */

export interface StepRow { n: number; id: string; step: Step; lossClass: LossClass; className: string; lost: string; before: number; after: number; qr: string | null }
export interface FrontierRow { point: number; bytes: number; qr: string | null; maxClass: LossClass | -1; loss: number; added: string[]; planned: boolean }
export interface Explanation {
  target: number;
  form: Form;
  level: QrEcLevel;
  report: string[];
  /** What the receiver learns: only the flag. */
  receiver: string;
  untouched: { bytes: number; qr: string | null };
  steps: StepRow[];
  frontier: FrontierRow[];
}

/** The plan as data: one row per step of the plan and one per frontier point. */
export function explainRows(r: PlanResult): Explanation {
  const v = (n: number) => { const x = versionFor(n, r.qr.level, r.qr.form); return x == null ? null : `${x}-${r.qr.level}`; };
  const planned = r.frontier.findIndex((p) => p.steps.length === r.plan.length && p.bytes === r.card);
  return {
    target: r.target, form: r.qr.form, level: r.qr.level, report: r.report,
    receiver: r.plan.some((s) => !lossless(s)) ? "The receiver learns only that the card was reduced (reduced: true, Bundle tag SUBSETTED); not which steps were taken."
      : r.model.reduced ? "The card is marked reduced (reduced: true, Bundle tag SUBSETTED) from before planning: the lift lost information or the input was tagged; the receiver learns nothing more."
      : "The card is not marked reduced.",
    untouched: { bytes: r.frontier[0].bytes, qr: v(r.frontier[0].bytes) },
    steps: r.plan.map((s, i) => ({ n: i + 1, id: s.id, step: { kind: s.kind, scope: s.scope, ...(s.component ? { component: s.component } : {}), ...(s.param != null ? { param: s.param } : {}) },
      lossClass: s.lossClass, className: LOSS_CLASSES[s.lossClass].split(":")[0], lost: s.lost, before: s.before, after: s.bytes, qr: v(s.bytes) })),
    frontier: r.frontier.map((p, i) => ({ point: i, bytes: p.bytes, qr: v(p.bytes), maxClass: p.maxClass, loss: Math.round(p.loss * 10) / 10,
      added: p.steps.slice(i ? r.frontier[i - 1].steps.length : 0).map((s) => s.id), planned: i === planned })),
  };
}

export function explain(r: PlanResult, opts: { frontier?: boolean } = {}): string {
  const e = explainRows(r);
  const out: string[] = [];
  out.push(`target: ${e.target} card bytes (${e.form === "viewer" ? "with the viewer link" : "bare shc2:/"}, level ${e.level})`);
  out.push(...e.report);
  out.push(e.receiver);
  out.push("");
  out.push("| # | step | class | what is lost | bytes before → after | QR |");
  out.push("|---|---|---|---|---|---|");
  out.push(`| 0 | (untouched) | – | – | ${e.untouched.bytes} | ${e.untouched.qr ?? "–"} |`);
  for (const s of e.steps) out.push(`| ${s.n} | ${s.id} | ${s.lossClass} ${s.className} | ${s.lost} | ${s.before} → ${s.after} | ${s.qr ?? "–"} |`);
  if (opts.frontier !== false) {
    out.push("");
    out.push("frontier (each point applies every step above it; ◀ the plan):");
    out.push("| point | bytes | QR | highest class | loss units | steps added since the previous point |");
    out.push("|---|---|---|---|---|---|");
    for (const p of e.frontier) out.push(`| ${p.point}${p.planned ? " ◀" : ""} | ${p.bytes} | ${p.qr ?? "–"} | ${p.maxClass < 0 ? "–" : p.maxClass} | ${p.loss} | ${p.added.join("; ") || "(untouched)"} |`);
  }
  return out.join("\n");
}
