/**
 * paste.ts — a pasted or dropped Bundle, through the lifter. Loaded on the first paste or drop (a
 * separate chunk: the lifter is large and a card or a sample never needs it).
 *
 * The viewer draws only what a card can hold, and has no rules of its own for anything else. So a
 * pasted Bundle is read by the lifter (codecs/cycle-log/lift) into the card's model, the codec writes
 * that model back as a Bundle, and the page draws that Bundle:
 *  - every resource carried as written, or written differently with nothing lost (a spelling change: "Z" for
 *    "+00:00", hours for minutes, a contained Patient): the codec's Bundle is shown at once, with a one-line note
 *    of the spelling differences that opens to the list;
 *  - anything not carried, or an item that would change meaning: nothing from the pasted JSON is drawn. The page shows the lift report (what is carried,
 *    changed and left out, with reasons; the items that would change meaning, with a checkbox per
 *    group, off by default) and a control to continue. Continuing shows the reduced record's Bundle,
 *    marked as reduced.
 * Nothing is stored and nothing is sent anywhere.
 */
import { lift, type AllowGroup, type LiftResult } from "../../codecs/cycle-log/lift/lift.ts";
import { normalize } from "../../codecs/cycle-log/model.ts";
import { decodeInput, encodeModelJson } from "../../site/shared/codec.ts";
import { allowBoxHtml, blockedGroups, blockedHtml, byReasonHtml, countsHtml, DIFFERENCES_EXPECTED, guideBoxHtml, outcomeGroups, refusalText, windowHtml } from "../../site/shared/lift-report.ts";
import type { PastedInfo } from "./render.ts";

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The Bundle the codec writes for a lifted model, and how it came about. */
export interface Written { bundle: any; text: string; info: PastedInfo }

export interface PasteDeps {
  app: HTMLElement;
  /** the cycle-log codec, compiled */
  codec: () => Promise<WebAssembly.Module>;
  /** draw a record from the codec's Bundle */
  draw: (w: Written) => void;
  /** the error box, for a codec failure */
  fail: (message: string) => void;
  focus: boolean;
  /** what follows the report (the other records, the paste box) */
  tail: string;
}

/** Whether the lifter's guideCodes option would read any code in this Bundle. */
export function hasGuideCodes(value: any): boolean {
  return (lift(value, { guideCodes: true, allow: "all" }).report.byReason["guide-code"] ?? 0) > 0;
}

/** Encode the lifted model with the codec and decode it: the Bundle a card with this record gives. */
export async function written(mod: WebAssembly.Module, r: LiftResult, exact: boolean): Promise<Written> {
  const g = outcomeGroups(r.report);
  const spelling = g.spelling.length + g.bundleSpelling.length;
  const e = await encodeModelJson(mod, JSON.stringify(normalize(r.model!)));
  if (e.status !== 0) throw new Error(`the codec refused the record (${e.statusName}: ${e.text})`);
  const d = await decodeInput(mod, e.bytes);
  if (d.status !== 0) throw new Error(`the codec could not read back its own record (${d.statusName}: ${d.text})`);
  return { bundle: JSON.parse(d.text), text: d.text, info: {
    exact, resources: r.report.resources.length, carried: g.asWritten.length, changed: g.spelling.length, excluded: g.notCarried.length, spelling,
    spellingHtml: exact && spelling ? `<p class="note">${esc(DIFFERENCES_EXPECTED)}</p>${byReasonHtml(r.report)}` : "",
  } };
}

/** The report page: nothing from the Bundle is drawn until Continue. */
export function reportPage(r: LiftResult, groups: AllowGroup[], allow: Set<AllowGroup>, guide: { offered: boolean; on: boolean }): string {
  const rep = r.report;
  const refused = !r.ok ? `<div class="refused" role="alert" id="refused"><p><b>Not read yet.</b> ${esc(refusalText(rep, r.refusal))}</p></div>` : "";
  const body = `${refused}${rep.blocked.length ? blockedHtml(rep) : ""}${allowBoxHtml(groups, allow)}${guide.offered ? guideBoxHtml(guide.on) : ""}${r.ok ? windowHtml(rep) + countsHtml(rep) : ""}<p class="note" id="differences-expected">${esc(DIFFERENCES_EXPECTED)}</p>${r.ok ? byReasonHtml(rep) : ""}`;
  return `<div class="pagehead"><h1 tabindex="-1">What a card can hold of this Bundle</h1>
<p class="lede">This viewer shows only what a card can hold. Read into the card's record, this Bundle would not come through exactly, so nothing from it is drawn yet. ${r.ok ? "Below is what would be carried as written, carried written differently, and not carried, each with its reason." : "Below are the items that stop it being read, with a way to leave them out."}</p></div>
<section id="paste-report" aria-labelledby="paste-report-h"><h2 id="paste-report-h">What the record would carry</h2>${body}</section>
<p class="actions"><button type="button" id="paste-continue"${r.ok ? "" : " disabled"}>Continue: show the record a card would hold</button></p>
${r.ok ? "" : `<p class="note" id="paste-continue-note">Allow the groups above to leave those items out, or fix the Bundle, to continue.</p>`}
<p>To reduce it step by step to a QR code, <a href="../codecs/cycle-log/fit/#from=pasted" data-fit-open>open the same Bundle in the fit page</a>.</p>`;
}

/** Read a pasted Bundle: draw it at once when it is carried exactly, else show the report and wait. */
export async function openPasted(value: any, deps: PasteDeps): Promise<void> {
  // carried with nothing lost (as written, or written differently): drawn at once
  const first = lift(value, {});
  const guideOffered = hasGuideCodes(value);
  if (first.ok && !first.report.loses && !guideOffered) { await drawLifted(first, true, deps); return; }
  const allow = new Set<AllowGroup>();
  const guide = { offered: guideOffered, on: false };
  let groups: AllowGroup[] = [];
  let current: LiftResult;
  const render = (focus: boolean) => {
    current = lift(value, { allow: [...allow], guideCodes: guide.on });
    // a group stays offered once seen, so allowing it does not make its checkbox vanish
    for (const g of blockedGroups(current.report)) if (!groups.includes(g)) groups.push(g);
    deps.app.classList.remove("opening");
    deps.app.innerHTML = reportPage(current, groups, allow, guide) + deps.tail;
    if (focus) deps.app.querySelector<HTMLElement>("h1")?.focus();
  };
  render(deps.focus);
  const onChange = (ev: Event) => {
    const el = ev.target as HTMLInputElement;
    if (el.dataset.allow) { el.checked ? allow.add(el.dataset.allow as AllowGroup) : allow.delete(el.dataset.allow as AllowGroup); }
    else if (el.id === "guide") guide.on = el.checked;
    else return;
    const id = el.dataset.allow ? `[data-allow="${el.dataset.allow}"]` : "#guide";
    render(false);
    deps.app.querySelector<HTMLElement>(id)?.focus();
  };
  const onClick = (ev: Event) => {
    if (!(ev.target as Element).closest("#paste-continue") || !current.ok) return;
    stop();
    void drawLifted(current, false, deps);
  };
  // the listeners go when the page shows something else (a record, another paste, a sample)
  const stop = () => { deps.app.removeEventListener("change", onChange); deps.app.removeEventListener("click", onClick); window.removeEventListener("hashchange", stop); };
  deps.app.addEventListener("change", onChange);
  deps.app.addEventListener("click", onClick);
  window.addEventListener("hashchange", stop);
  pending = stop;
}
/** The report page's listeners, while it is shown. */
let pending: (() => void) | null = null;
export const closePasted = () => { pending?.(); pending = null; };

async function drawLifted(r: LiftResult, exact: boolean, deps: PasteDeps) {
  let w: Written;
  try { w = await written(await deps.codec(), r, exact); }
  catch (e) { deps.fail(`The record could not be written as a card: ${(e as Error).message}.`); return; }
  deps.draw(w);
}
