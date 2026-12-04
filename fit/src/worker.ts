// The fit page's worker: lifts a Bundle (codecs/cycle-year/lift/lift.ts) and plans its reduction
// (lift/plan.ts), so the page stays responsive while the planner encodes candidate cards. Every
// request carries an id; the reply echoes it. A newer plan aborts the one running.
//
//   init  { module, codecId }                 the codec module the page compiled
//   lift  { text, options }                   → { ok, refusal, report, model, untouchedKinds, inputReduced, inputEntries, guideCodes }
//   plan  { target, hints }                   → progress messages { progress } (with each new frontier point), then { result, card, bundle }
//   point { steps }                           → { model, card, bundle } for a frontier point (its steps, replayed)
//   abort {}                                  stops the plan running
//   catalog {}                                → { rules } the rules that apply to the lifted record (rules.ts)
//   table { rows: [{ steps, on }] }           → { start, rows: [{ bytes, saved, phrase, nothing, error }], model, card, bundle }:
//                                               each row measured after the checked rows above it, by encoding

import { lift, type LiftOptions } from "../../codecs/cycle-year/lift/lift.ts";
import { apply, moduleEncoder, plan, type PlanHints, type Target } from "../../codecs/cycle-year/lift/plan.ts";
import type { Step } from "../../codecs/cycle-year/lift/steps.ts";
import { normalize, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { pack } from "../../src/card.ts";
import { entryKinds } from "./entries.ts";
import { catalog, effectPhrase } from "./rules.ts";

type Json = any;
let mod: WebAssembly.Module | null = null;
let codecId = 1;
let parsed: { text: string; value: Json } | null = null;
let original: CycleYear | null = null;
let running: AbortController | null = null;
/** Models after a list of steps, by the list: reordering recomputes only what changed. Cleared with each new lift. */
let tableCache = new Map<string, { m: CycleYear | null; bytes: number; text: string; error?: string }>();

function call(fn: string, input: Uint8Array): { status: number; bytes: Uint8Array; text: string } {
  const ex = new WebAssembly.Instance(mod!, {}).exports as any;
  const ptr = ex.shc_alloc(input.length) >>> 0;
  new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  const rec = ex[fn](ptr, input.length) >>> 0;
  const dv = new DataView(ex.memory.buffer);
  const status = dv.getInt32(rec, true), p = dv.getUint32(rec + 4, true), n = dv.getUint32(rec + 8, true);
  const bytes = new Uint8Array(ex.memory.buffer, p, n).slice();
  return { status, bytes, text: status === 0 && fn === "shc_encode" ? "" : new TextDecoder().decode(bytes) };
}
/** The card for a model, and the Bundle a receiver gets from it (the codec's own decode). */
function card(m: CycleYear): { card: Uint8Array; bundle: string } {
  const e = call("shc_encode", new TextEncoder().encode(JSON.stringify(normalize(m))));
  if (e.status) throw new Error(`the codec refused the model: ${e.text}`);
  const d = call("shc_decode", e.bytes);
  if (d.status) throw new Error(`the codec could not read back its own card: ${d.text}`);
  return { card: pack({ codec: { id: codecId }, input: e.bytes }), bundle: d.text };
}

/** Whether a Bundle has codes the lifter's guideCodes option reads (asked once per Bundle). */
let guideFor: { text: string; seen: boolean } | null = null;
function guideSeen(p: { text: string; value: Json }): boolean {
  if (guideFor?.text !== p.text) guideFor = { text: p.text, seen: (lift(p.value, { guideCodes: true, allow: "all" }).report.byReason["guide-code"] ?? 0) > 0 };
  return guideFor.seen;
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, type } = ev.data;
  const reply = (body: object) => (self as any).postMessage({ id, ...body });
  try {
    if (type === "init") { mod = ev.data.module; codecId = ev.data.codecId; reply({}); return; }
    if (type === "abort") { running?.abort(); reply({}); return; }
    if (type === "lift") {
      if (parsed?.text !== ev.data.text) {
        let value: Json;
        try { value = JSON.parse(ev.data.text); } catch (e) { reply({ error: `This is not JSON: ${(e as Error).message}` }); return; }
        parsed = { text: ev.data.text, value };
      }
      const opts = ev.data.options as LiftOptions;
      const r = lift(parsed.value, opts);
      // whether the Bundle has Period Tracking guide codes, so the page offers the guideCodes option only then:
      // the lifter reports each such code it reads as guide-code, so read it once more with the option on
      const guideCodes = opts.guideCodes ? (r.report.byReason["guide-code"] ?? 0) > 0 : guideSeen(parsed);
      original = r.ok ? r.model : null;
      tableCache = new Map();
      // the untouched card's Bundle, counted by kind of entry: what the page explains a reduced card's Bundle against
      let untouchedKinds = null;
      try { if (original) untouchedKinds = entryKinds(JSON.parse(card(original).bundle)); } catch { /* the plan reports a codec failure itself */ }
      // the Bundle arrived marked as reduced (SUBSETTED on the Bundle, or on a resource that is carried), as opposed to
      // a model marked reduced for another reason: the page says "already reduced before it reached this page" only then
      const subsetted = (t: any) => t?.system === "http://terminology.hl7.org/CodeSystem/v3-ObservationValue" && t?.code === "SUBSETTED";
      const inputReduced = (parsed.value?.meta?.tag ?? []).some(subsetted) || r.report.resources.some((x) => x.outcome !== "excluded" && x.notes.some((n) => n.reason === "subsetted-resource"));
      reply({ ok: r.ok, refusal: r.refusal ?? null, report: r.report, model: r.model, untouchedKinds, inputReduced, inputEntries: Array.isArray(parsed.value?.entry) ? parsed.value.entry.length : 0, guideCodes });
      return;
    }
    if (!original) throw new Error("no lifted record");
    if (type === "plan") {
      running?.abort();
      const ctl = (running = new AbortController());
      const result = await plan(original, ev.data.target as Target, ev.data.hints as PlanHints, {
        codec: moduleEncoder(mod!), signal: ctl.signal, compact: true,
        onProgress: (p) => { if (!ctl.signal.aborted) reply({ progress: { round: p.round, bytes: p.bytes, met: p.met, point: p.point } }); },
      });
      if (running === ctl) running = null;
      reply({ result, ...card(result.model) });
      return;
    }
    if (type === "catalog") { reply({ rules: catalog(original) }); return; }
    if (type === "table") {
      const at = (steps: Step[]) => {
        const k = JSON.stringify(steps);
        let hit = tableCache.get(k);
        if (!hit) {
          try {
            const m = steps.length ? apply(original!, steps) : normalize(original!);
            const e = call("shc_encode", new TextEncoder().encode(JSON.stringify(m)));
            hit = e.status ? { m, bytes: NaN, text: "", error: e.text } : { m, bytes: e.bytes.length + 3, text: JSON.stringify(m) };
          } catch (err) { hit = { m: null, bytes: NaN, text: "", error: (err as Error).message }; }
          tableCache.set(k, hit);
        }
        return hit;
      };
      const start = at([]);
      let above: Step[] = [];
      const rows = (ev.data.rows as { steps: Step[]; on: boolean }[]).map((r) => {
        const base = at(above), t = at([...above, ...r.steps]);
        const out = { bytes: t.bytes, saved: base.bytes - t.bytes, phrase: t.m && base.m ? effectPhrase(base.m, t.m) : "", nothing: !t.error && t.text === base.text, error: t.error ?? null };
        if (r.on && !t.error) above = [...above, ...r.steps];
        return out;
      });
      const fin = at(above);
      reply({ start: start.bytes, rows, ...(fin.m ? { model: fin.m, ...card(fin.m) } : {}) });
      return;
    }
    if (type === "point") {
      const model = apply(original, ev.data.steps as Step[]);
      reply({ model, ...card(model) });
      return;
    }
    throw new Error(`unknown request ${type}`);
  } catch (e) {
    const err = e as Error;
    reply({ error: err?.message || String(e), aborted: err?.name === "AbortError" });
  }
};
