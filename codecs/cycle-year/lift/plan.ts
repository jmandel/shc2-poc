/**
 * plan.ts — fit a cycle-year model into a target size by named, ordered degradation steps.
 *
 *   plan(model, target, hints?)  → { plan, frontier, model, card, bytes, version, met, report }
 *   apply(model, steps, opts?)   → the reduced model (deterministic, replayable from the step list)
 *   explain(result)              → a readable table: step, what was lost, bytes before and after
 *
 * Every candidate step is measured by really encoding the reduced model with the codec
 * (cycle-year.wasm; a few milliseconds each), never estimated. The default chooser is greedy:
 * among the candidates that save bytes, take the lowest loss class; within it the most bytes
 * saved per loss unit (class 4: the least important part first, steps.ts PRIORITY). It stops
 * when the target is met for the plan, and carries on to the smallest reachable card for the
 * frontier, so a caller or a UI can pick another point.
 *
 * A reduced card says so: unless hints.marker is false, apply() adds one coded interval over
 * the whole window, code <REDUCTION_SYSTEM>|reduced, value <REDUCTION_SYSTEM>|r1:<summary>
 * (loss classes, omitted parts, days cut; or every step with marker "steps"). This is an
 * interim spelling inside the current model, about 45 bytes because the code system is spelled
 * out; LIFT.md "Proposed model change" proposes a real field of a few bytes. The marker's bytes
 * are counted in every measurement.
 */
import { normalize, type CycleYear } from "../model.ts";
import { MODULE, encodeModel, load } from "../codec-host.ts";
import { qrDataCapacityBits, qrSegmentsBitLength, type QrEcLevel } from "../../../src/qr.ts";
import { SCHEME, VIEWER } from "../../../src/transport.ts";
import { LOSS_CLASSES, applyStep, candidates, stepId, type LossClass, type RankedStep, type Step, type StepHints } from "./steps.ts";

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
/* The reduction marker (interim)                                      */
/* ------------------------------------------------------------------ */

/** Interim: a code system for "this card was reduced"; not published. See LIFT.md "Proposed model change". */
export const REDUCTION_SYSTEM = "https://joshuamandel.com/shc2-poc/CodeSystem/reduction";
const KIND_SHORT: Record<Step["kind"], string> = { labels: "L", "flow-none": "F0", grid: "G", history: "H", points: "P", parent: "A", bands: "B", flow: "F", negatives: "N", omit: "O", window: "W" };
/**
 * The steps in a compact code: kind.scope.param, custom series by their index in the original
 * card. A code holds at most 128 characters; a longer list is cut to 123 and ends "+more", so
 * the code never gets shorter as steps are added (a shrinking marker would look like a saving).
 */
export function reductionCode(original: CycleYear, steps: Step[], detail: MarkerDetail = "summary"): string {
  const customs = (normalize(original).custom ?? []).map((c) => c.code);
  const scope = (s: Step) => (s.scope === "window" || s.scope === "history" ? null : s.scope.startsWith("custom:") ? `c${customs.indexOf(s.scope.slice(7))}` : s.scope);
  let code: string;
  if (detail === "steps") {
    const short = (s: Step) => [KIND_SHORT[s.kind], scope(s), s.param].filter((x) => x != null).join(".");
    code = `r1:${steps.map(short).join(",")}`;
  } else {
    // summary: the loss classes taken, the parts omitted, the days cut from the window
    const classes = [...new Set(steps.map(classOf))].sort().join("");
    const omitted = steps.filter((s) => s.kind === "omit").map(scope);
    const cut = steps.filter((s) => s.kind === "window").reduce((a, s) => a + Number(s.param), 0);
    code = `r1:c${classes}${omitted.length ? `:o.${omitted.join(".")}` : ""}${cut ? `:w${cut}` : ""}`;
  }
  return code.length <= 128 ? code : `${code.slice(0, 123)}+more`;
}
/** What the marker spells out: a summary (default), every step, or nothing. */
export type MarkerDetail = "summary" | "steps";
const CLASS_OF: Record<Step["kind"], LossClass> = { labels: 1, "flow-none": 1, grid: 2, history: 2, points: 3, parent: 3, bands: 3, flow: 3, negatives: 4, omit: 4, window: 5 };
const classOf = (s: Step): LossClass => (s.kind === "labels" && s.scope === "redundant" ? 0 : CLASS_OF[s.kind]);
/** Steps that lose nothing (class 0) do not make a card "reduced". */
export const lossless = (s: Step) => s.kind === "labels" && s.scope === "redundant";

/* ------------------------------------------------------------------ */
/* apply                                                               */
/* ------------------------------------------------------------------ */

/** Apply steps in order; with the marker (default) the result says it was reduced and by which steps. */
export function apply(model: CycleYear, steps: Step[], opts: { marker?: boolean | MarkerDetail } = {}): CycleYear {
  let m = normalize(model);
  for (const s of steps) m = applyStep(m, s);
  return opts.marker === false ? m : finalize(m, model, steps, opts.marker === "steps" ? "steps" : "summary");
}
/** The reduced model plus the marker naming the steps (nothing when no step was taken). */
export function finalize(reduced: CycleYear, original: CycleYear, all: Step[], detail: MarkerDetail = "summary"): CycleYear {
  const steps = all.filter((s) => !lossless(s));
  if (!steps.length) return reduced;
  const iv = { code: `${REDUCTION_SYSTEM}|reduced`, value: `${REDUCTION_SYSTEM}|${reductionCode(original, steps, detail)}`, start: 0, end: reduced.days - 1 };
  return normalize({ ...reduced, intervals: [...(reduced.intervals ?? []), iv] });
}

/* ------------------------------------------------------------------ */
/* plan                                                                */
/* ------------------------------------------------------------------ */

/** saved: bytes before − after. gain: what the chooser ranks by; equal to saved, except that the first step is not charged for the reduction marker (every reduced card pays it once). */
export interface Measured extends RankedStep { before: number; bytes: number; saved: number; gain: number }
export interface Point { bytes: number; version: number | null; maxClass: LossClass | -1; loss: number; steps: Measured[] }
export interface ChooseContext { model: CycleYear; bytes: number; target: number; applied: Measured[] }
export interface PlanHints extends StepHints {
  /** Consider shortening the window (class 5) before omitting series (class 4). */
  preferWindowOverSeries?: boolean;
  /** The reduction marker: "summary" (default; loss classes, omitted parts, days cut), "steps" (every step), or false (none: a receiver cannot tell). */
  marker?: boolean | MarkerDetail;
  /** Execute these steps as given (no search); the target is only checked. */
  steps?: Step[];
  /** Choose the next step from the measured candidates (null stops). Replaces the default heuristic. */
  choose?: (candidates: Measured[], ctx: ChooseContext) => Measured | null;
  /** Compute the frontier down to the smallest reachable card (default true); false stops at the target. */
  frontier?: boolean;
}
export interface PlanResult {
  target: number;
  qr: { level: QrEcLevel; form: Form };
  met: boolean;
  plan: Measured[];
  frontier: Point[];
  model: CycleYear;
  card: number;
  version: number | null;
  report: string[];
  /** Every round of the search: the candidates measured and the one chosen (for audits and UIs). */
  rounds: { chosen: string; candidates: { id: string; lossClass: LossClass; loss: number; bytes: number; gain: number }[] }[];
}

let MOD: WebAssembly.Module | null = null;
async function codec() { return (MOD ??= await load(MODULE)); }
/** Card bytes for a model, by encoding it. */
export function cardBytes(mod: WebAssembly.Module, m: CycleYear): number {
  const e = encodeModel(mod, JSON.stringify(normalize(m)));
  if (e.status) throw new Error(`encoder refused a reduced model: ${e.text}`);
  return e.bytes.length + CARD_OVERHEAD;
}

/** The default chooser. */
export function greedy(cands: Measured[], ctx: ChooseContext, hints: PlanHints = {}): Measured | null {
  void ctx;
  const helpful = cands.filter((c) => c.gain > 0);
  if (!helpful.length) return null;
  const eff = (c: Measured) => (c.lossClass === 5 && hints.preferWindowOverSeries ? 3.5 : c.lossClass);
  const min = Math.min(...helpful.map(eff));
  const pool = helpful.filter((c) => eff(c) === min);
  const score = (c: Measured) => (min === 4 ? -c.loss : c.gain / Math.max(c.loss, 1e-9));
  return pool.sort((a, b) => score(b) - score(a) || b.gain - a.gain || (a.id < b.id ? -1 : 1))[0];
}

export async function plan(model: CycleYear, target: Target, hints: PlanHints = {}): Promise<PlanResult> {
  const mod = await codec();
  const original = normalize(model);
  const limit = targetBytes(target), qr = qrOf(target);
  const marker = hints.marker !== false;
  const detail: MarkerDetail = hints.marker === "steps" ? "steps" : "summary";
  /** Bytes of the card after `next` on the current state (the marker names every step so far). */
  const measureFrom = (state: CycleYear, steps: Step[], next: Step | null) => {
    const reduced = next ? applyStep(state, next) : state;
    const all = next ? [...steps, next] : steps;
    return { reduced, bytes: cardBytes(mod, marker ? finalize(reduced, original, all, detail) : reduced) };
  };
  const point = (bytes: number, steps: Measured[]): Point => ({
    bytes, version: versionFor(bytes, qr.level, qr.form), maxClass: steps.reduce((a, s) => Math.max(a, s.lossClass), -1) as LossClass | -1,
    loss: steps.reduce((a, s) => a + s.loss, 0), steps: [...steps],
  });
  const start = measureFrom(original, [], null).bytes;
  const frontier: Point[] = [point(start, [])];
  const applied: Measured[] = [];
  const rounds: PlanResult["rounds"] = [];
  let state = original, bytes = start;

  if (hints.steps) {
    for (const s of hints.steps) {
      const ranked = candidates(state, {}).find((c) => c.id === stepId(s)) ?? { ...s, id: stepId(s), lossClass: 4 as LossClass, loss: 0, lost: "(not offered for this card; applied as given)" };
      const { reduced, bytes: after } = measureFrom(state, applied, s);
      const m: Measured = { ...ranked, before: bytes, bytes: after, saved: bytes - after, gain: bytes - after };
      applied.push(m); state = reduced; bytes = after; frontier.push(point(bytes, applied));
    }
  } else {
    const wantFrontier = hints.frontier !== false;
    for (let guard = 0; guard < 400; guard++) {
      if (!wantFrontier && bytes <= limit) break;
      const reducedOf = new Map<string, CycleYear>();
      const cands: Measured[] = candidates(state, hints).map((c) => {
        const { reduced, bytes: after } = measureFrom(state, applied, c);
        reducedOf.set(c.id, reduced);
        const base = marker && !applied.length ? cardBytes(mod, finalize(state, original, [c], detail)) : bytes;
        return { ...c, before: bytes, bytes: after, saved: bytes - after, gain: base - after };
      });
      const ctx = { model: state, bytes, target: limit, applied: [...applied] };
      const pick = hints.choose ? hints.choose(cands, ctx) : greedy(cands, ctx, hints);
      if (!pick) break;
      rounds.push({ chosen: pick.id, candidates: cands.map(({ id, lossClass, loss, bytes, gain }) => ({ id, lossClass, loss, bytes, gain })) });
      applied.push(pick); state = reducedOf.get(pick.id) ?? applyStep(state, pick); bytes = pick.bytes;
      frontier.push(point(bytes, applied));
    }
  }
  // the frontier keeps the points smaller than every point before them (a step that grew the card is only a means to a later point)
  const path = frontier.splice(0);
  for (const p of path) if (hints.steps || !frontier.length || p.bytes < frontier[frontier.length - 1].bytes) frontier.push(p);
  // the plan: the shortest prefix that meets the target, else the smallest reachable card
  const firstFit = frontier.findIndex((p) => p.bytes <= limit);
  const chosen = hints.steps ? frontier[frontier.length - 1] : firstFit >= 0 ? frontier[firstFit] : frontier[frontier.length - 1];
  const met = chosen.bytes <= limit;
  const out = apply(original, chosen.steps, { marker: marker ? detail : false });
  const report: string[] = [];
  report.push(met ? `fits: ${chosen.bytes} of ${limit} card bytes after ${chosen.steps.length} step(s)` : `UNREACHABLE: the smallest card reachable with these hints is ${Math.min(...frontier.map((p) => p.bytes))} bytes (target ${limit})`);
  const cov = (m: CycleYear) => new Set((m.coverage ?? []).map((c) => JSON.stringify(c)));
  const before = cov(original), after = cov(out);
  const lostCov = [...before].filter((c) => !after.has(c)), newCov = [...after].filter((c) => !before.has(c));
  if (lostCov.length) report.push(`completeness statements removed or narrowed: ${lostCov.map(fmtCov).join("; ")}${newCov.length ? `; now: ${newCov.map(fmtCov).join("; ")}` : ""}`);
  const lossy = chosen.steps.filter((s) => !lossless(s));
  if (lossy.length) report.push(marker ? `marked as reduced: ${REDUCTION_SYSTEM}|${reductionCode(original, lossy, detail)}` : "NOT marked as reduced (hints.marker false): a receiver cannot tell");
  return { target: limit, qr, met, plan: chosen.steps, frontier, model: out, card: chosen.bytes, version: versionFor(chosen.bytes, qr.level, qr.form), report, rounds };
}
const fmtCov = (s: string) => { const c = JSON.parse(s); return `${c.series} ${c.status} days ${c.start}–${c.end}`; };

/* ------------------------------------------------------------------ */
/* explain                                                             */
/* ------------------------------------------------------------------ */

export function explain(r: PlanResult, opts: { frontier?: boolean } = {}): string {
  const out: string[] = [];
  const v = (n: number) => { const x = versionFor(n, r.qr.level, r.qr.form); return x == null ? "–" : `${x}-${r.qr.level}`; };
  out.push(`target: ${r.target} card bytes (${r.qr.form === "viewer" ? "with the viewer link" : "bare shc2:/"}, level ${r.qr.level})`);
  out.push(...r.report);
  const start = r.frontier[0].bytes;
  out.push("");
  out.push("| # | step | class | what is lost | bytes before → after | QR |");
  out.push("|---|---|---|---|---|---|");
  out.push(`| 0 | (untouched) | – | – | ${start} | ${v(start)} |`);
  r.plan.forEach((s, i) => out.push(`| ${i + 1} | ${s.id} | ${s.lossClass} ${LOSS_CLASSES[s.lossClass].split(":")[0]} | ${s.lost} | ${s.before} → ${s.bytes} | ${v(s.bytes)} |`));
  if (opts.frontier !== false) {
    out.push("");
    out.push("frontier (each point applies every step above it):");
    out.push("| point | bytes | QR | highest class | loss units | steps added since the previous point |");
    out.push("|---|---|---|---|---|---|");
    r.frontier.forEach((p, i) => {
      const added = p.steps.slice(i ? r.frontier[i - 1].steps.length : 0).map((s) => s.id).join("; ");
      out.push(`| ${i} | ${p.bytes} | ${v(p.bytes)} | ${p.maxClass < 0 ? "–" : p.maxClass} | ${Math.round(p.loss * 10) / 10} | ${added || "(untouched)"} |`);
    });
  }
  return out.join("\n");
}
