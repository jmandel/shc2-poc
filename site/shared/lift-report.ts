// The lift report in words, shared by the fit page and the viewer's paste path: what the model carries
// of a Bundle, what changed and what was left out, each with its reason, and the items that would change
// meaning if left out silently, with a checkbox per group to allow leaving them out. HTML strings, no
// DOM. The controls carry data-allow="<group>" and id="guide"; the page wires them.

import { ALLOW_GROUPS, REASONS, type AllowGroup, type LiftReport, type Note, type ResourceReport } from "../../codecs/cycle-log/lift/lift.ts";
import { REASON_TEXT } from "./reasons.ts";

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const num = new Intl.NumberFormat("en-US");

/** The plain-language text of a lift reason code (reasons.ts; lift's own text if the page does not know it yet). */
export const reasonText = (r: string) => REASON_TEXT[r] ?? REASONS[r]?.text ?? r;
export const codeText = (c?: { system?: string; code?: string; display?: string; text?: string }) =>
  !c ? "" : (c.display ?? c.text) ? (c.code ? `${c.display ?? c.text} (${c.code})` : (c.display ?? c.text)!) : c.code ?? "";

/** What allowing each blocking group does, in words. */
export const ALLOW_MEANS: Record<AllowGroup, string> = {
  retracted: "Allowing it leaves the retracted rows out, which is what a receiver should do with them anyway.",
  "not-final": "Allowing it leaves out facts that are not settled, amended or corrected ones included.",
  negated: "Allowing it leaves out procedures recorded as not done.",
  "data-absent": "Allowing it leaves out facts recorded as missing.",
  modifier: "Allowing it leaves out each resource carrying an element that changes its meaning. A name with a use is left out on its own; a Patient marked inactive, deceased or linked is left out whole, so the card carries no name and no birth date.",
  "other-subject": "Allowing it leaves out facts about someone or something else.",
  qualified: "Allowing it leaves out values that are bounds (such as less than 5) rather than measurements.",
  uncertain: "Allowing it leaves out conditions that are not confirmed (unconfirmed, provisional or differential).",
};

/** Why the Bundle was not read: the blocked items, or lift's own refusal. */
export function refusalText(report: LiftReport, refusal: string | null | undefined): string {
  const n = report.blocked.length;
  if (n) return `${num.format(n)} item${n === 1 ? "" : "s"} would change what other data mean if left out silently. Allow their group below to leave them out, or fix the Bundle.`;
  return refusal ?? "The Bundle was refused.";
}

/** The blocking items, by group. */
export function blockedHtml(report: LiftReport): string {
  const byGroup = new Map<string, LiftReport["blocked"]>();
  for (const b of report.blocked) { const g = REASONS[b.reason]?.group ?? "?"; byGroup.set(g, [...(byGroup.get(g) ?? []), b]); }
  return `<div class="blocked" id="blocked"><h3>Items that change meaning</h3>${[...byGroup].map(([g, items]) => `<p><b>${esc(g)}</b>: ${num.format(items.length)} item${items.length === 1 ? "" : "s"}</p>
<div class="tablewrap"><table class="items"><thead><tr><th>Resource</th><th>Code</th><th>Date</th><th>Element</th></tr></thead><tbody>${items.slice(0, 20).map((b) => {
    const res = report.resources.find((x) => x.at === b.at);
    return `<tr><td class="rt">${esc(res?.resourceType ?? "")} <span class="note">entry ${esc(b.at)}</span></td><td data-label="Code">${esc(codeText(res?.code))}</td><td data-label="Date" class="d">${esc(res?.date ?? "")}</td><td data-label="Element">${esc(b.path)}: ${esc(reasonText(b.reason))}${b.detail ? ` (${esc(b.detail)})` : ""}</td></tr>`;
  }).join("")}</tbody></table></div>${items.length > 20 ? `<p class="note">and ${num.format(items.length - 20)} more</p>` : ""}`).join("")}</div>`;
}

/** The groups the report blocks on (in ALLOW_GROUPS order). */
export const blockedGroups = (report: LiftReport): AllowGroup[] =>
  (Object.keys(ALLOW_GROUPS) as AllowGroup[]).filter((g) => report.blocked.some((b) => REASONS[b.reason]?.group === g));

/** A checkbox per group, off unless allowed. */
export function allowBoxHtml(groups: AllowGroup[], allowed: Set<AllowGroup>): string {
  if (!groups.length) return "";
  return `<fieldset class="allow" id="allow"><legend>Leave out items that would change meaning</legend>
<p class="note">Allowing a group never carries the item with the troublesome element ignored: the item is left out, and the report says so.</p>
${groups.map((g) => `<label class="check"><input type="checkbox" data-allow="${g}"${allowed.has(g) ? " checked" : ""}> <span><b>Allow ${esc(g)}</b>. ${esc(ALLOW_MEANS[g])} <span class="note">Covers ${esc(ALLOW_GROUPS[g])}.</span></span></label>`).join("")}</fieldset>`;
}

/** The guideCodes option, offered only when the Bundle has such codes (the caller decides). */
export function guideBoxHtml(checked: boolean): string {
  return `<label class="check"><input type="checkbox" id="guide"${checked ? " checked" : ""}> <span>This Bundle uses codes from the Period Tracking guide; read them as this project's bleeding, flow and symptom codes</span></label>`;
}

export function windowHtml(report: LiftReport): string {
  const w = report.window;
  return w ? `<p>Tracking window: from ${esc(w.start)}, ${num.format(w.days)} days (${w.from === "facts" ? "the span of the dated facts; the Bundle has no window Observation" : w.from === "caller" ? "set by the caller" : "from the Bundle's window Observation"}).</p>` : "";
}

/** Said once on each page that shows a lift report. */
export const DIFFERENCES_EXPECTED = "Nearly any Bundle not written by this project's decoder shows differences here. That is intended: the card holds exactly what the project's FHIR profiles describe, so whatever a Bundle says beyond them is either written differently (nothing lost) or not carried.";

/**
 * Every resource in one of three groups: carried as written (it conforms); carried, written differently (each
 * difference is a named spelling change that loses nothing; the card is not marked); not carried (something of it,
 * or all of it, is left out or changed with a loss; the card is marked reduced).
 */
export function outcomeGroups(report: LiftReport) {
  const lost = (x: ResourceReport) => x.outcome === "excluded" || x.notes.some((n) => n.loss);
  const asWritten = report.resources.filter((x) => x.outcome === "exact" && !x.notes.length);
  const spelling = report.resources.filter((x) => !lost(x) && !asWritten.includes(x));
  const notCarried = report.resources.filter(lost);
  return { asWritten, spelling, notCarried, bundleSpelling: report.bundle.filter((n) => !n.loss), bundleLost: report.bundle.filter((n) => n.loss) };
}

export function countsHtml(report: LiftReport): string {
  const g = outcomeGroups(report);
  const total = report.resources.length;
  return `<ul class="counts" id="counts">
<li><b>${num.format(g.asWritten.length)}</b> carried as written</li>
<li><b>${num.format(g.spelling.length)}</b> carried, written differently (nothing lost)</li>
<li><b>${num.format(g.notCarried.length)}</b> not carried in full (the card is marked reduced)</li></ul>
<p class="note">${num.format(total)} resources in the Bundle.</p>`;
}

/** The notes of one group, by reason, each reason's resources folded by kind of resource, place and detail. */
function reasonBlocks(items: { x: ResourceReport | null; n: Note }[]): string {
  const reasons = new Map<string, typeof items>();
  for (const it of items) reasons.set(it.n.reason, [...(reasons.get(it.n.reason) ?? []), it]);
  return [...reasons].sort((a, b) => b[1].length - a[1].length).map(([reason, its]) => {
    const resources = new Set(its.map((i) => i.x)).size;
    // a handful: one row per resource; more: one row per kind of resource, place (indices folded) and detail, with a count
    let rows: string;
    if (its.length <= 8) rows = its.map(({ x, n }) => `<tr><td class="rt">${esc(x?.resourceType ?? "Bundle")}</td><td data-label="Code">${esc(codeText(x?.code))}</td><td data-label="Date" class="d">${esc(x?.date ?? "")}</td><td data-label="Where">${esc(n.path)}${n.detail ? ` (${esc(n.detail)})` : ""}</td></tr>`).join("");
    else {
      const fold = new Map<string, { type: string; where: string; detail: string; n: number }>();
      for (const { x, n } of its) {
        const where = n.path.replace(/\[\d+\]/g, "[ ]");
        const k = `${x?.resourceType}|${where}|${n.detail ?? ""}`;
        const f = fold.get(k) ?? { type: x?.resourceType ?? "Bundle", where, detail: n.detail ?? "", n: 0 };
        f.n++;
        fold.set(k, f);
      }
      rows = [...fold.values()].sort((a, b) => b.n - a.n).map((f) => `<tr><td class="rt">${esc(f.type)}</td><td data-label="Times" class="n">${num.format(f.n)}</td><td data-label="Date" class="d"></td><td data-label="Where">${esc(f.where)}${f.detail ? ` (${esc(f.detail)})` : ""}</td></tr>`).join("");
    }
    const head = its.length <= 8 ? `<th>Resource</th><th>Code</th><th>Date</th><th>Where</th>` : `<th>Resource</th><th class="n">Times</th><th></th><th>Where</th>`;
    return `<details class="reason"${resources <= 5 ? " open" : ""}><summary><b>${esc(reasonText(reason))}</b>: ${num.format(resources)} resource${resources === 1 ? "" : "s"}${its.length > resources ? `, ${num.format(its.length)} places` : ""}</summary>
<div class="tablewrap"><table class="items"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div></details>`;
  }).join("");
}

/** The two groups with differences, by reason: written differently (nothing lost), and not carried. */
export function byReasonHtml(report: LiftReport): string {
  const spelling: { x: ResourceReport | null; n: Note }[] = [], lost: { x: ResourceReport | null; n: Note }[] = [];
  for (const x of report.resources) for (const n of x.notes) ((x.outcome === "excluded" || n.loss) ? lost : spelling).push({ x, n });
  for (const n of report.bundle) (n.loss ? lost : spelling).push({ x: null, n });
  const out = (spelling.length ? `<h3 id="lift-written-differently">Carried, written differently (nothing lost)</h3>${reasonBlocks(spelling)}` : "")
    + (lost.length ? `<h3 id="lift-not-carried">Not carried (the card is marked reduced)</h3>${reasonBlocks(lost)}` : "");
  return out || `<p>Every resource is carried as written: the Bundle conforms to the project's FHIR profiles, and the Bundle the codec writes back says the same.</p>`;
}
