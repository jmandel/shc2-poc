/**
 * The fit page: read any FHIR Bundle of cycle tracking into the cycle-year model with a report on
 * every resource (codecs/cycle-year/lift/lift.ts), then reduce the record by named steps until it
 * fits a chosen QR code (lift/plan.ts). The lifting and planning run in a worker (worker.ts); this
 * file draws the page and keeps its state. Nothing is uploaded.
 */
import { sampleTitle } from "../../site/shared/terms.ts";
import { SAMPLES } from "../../viewer/src/generated/samples.ts";
import { VARIANTS } from "../../codecs/cycle-year/lift/variants.ts";
import { ALLOW_GROUPS, REASONS, type AllowGroup, type LiftReport } from "../../codecs/cycle-year/lift/lift.ts";
import { capacity, explainRows, versionFor, type Form, type PlanResult, type Point } from "../../codecs/cycle-year/lift/plan.ts";
import { LOSS_CLASSES, PARTS, partOf, presentParts, priorityOrder, type LossClass, type Step } from "../../codecs/cycle-year/lift/steps.ts";
import { addDays, type CycleYear } from "../../codecs/cycle-year/model.ts";
import type { QrEcLevel } from "../../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText, toQr, toViewerQr, VIEWER } from "../../src/transport.ts";
import { qrToSvg } from "../../src/qr.ts";
import { CODEC_ID, esc, loadModules, missingFeatures, num } from "../../site/shared/runtime.ts";
import { QR_LINES } from "../../site/shared/qrfit.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { compare, partName, PART_NAMES } from "./compare.ts";
import { frontierChart, bindChart } from "./chart.ts";
import { REASON_TEXT } from "./reasons.ts";
import { completeness, liftLoss, lostNothing } from "./carried.ts";
import { decodeState, encodeState, type FitUrlState } from "./url-state.ts";
import { stepTitle } from "./titles.ts";
import { entryDiff, entryKinds, type Kinds } from "./entries.ts";

const app = document.getElementById("app")!;

/* ---------------- talking to the worker ---------------- */

let worker: Worker;
let seq = 0;
const pending = new Map<number, { done: (d: any) => void; progress?: (p: any) => void }>();
class Aborted extends Error {}
function ask<T = any>(type: string, body: object = {}, progress?: (p: any) => void): Promise<T> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { done: (d) => (d.aborted ? reject(new Aborted(d.error)) : d.error ? reject(new Error(d.error)) : resolve(d)), progress });
    worker.postMessage({ id, type, ...body });
  });
}
/** "Working…" after 200 ms, so short updates do not flicker. */
let busyCount = 0;
let busyTimer: ReturnType<typeof setTimeout> | null = null;
/** body[data-settled]: nothing is running or scheduled, the background frontier included (for tests and anyone waiting on the page). */
function markSettled() { if (busyCount === 0 && !planTimer && !frontierRunning) document.body.dataset.settled = "1"; else delete document.body.dataset.settled; }
/**
 * The sticky "Working…" bar covers only what the person is waiting for: reading the Bundle and
 * finding the plan for the target. It appears after 200 ms and is cleared when the last such
 * request ends, however it ends. The frontier beyond the target is never shown here.
 */
async function busy<T>(p: Promise<T>, label = "Working…"): Promise<T> {
  busyCount++;
  markSettled();
  if (!busyTimer) busyTimer = setTimeout(() => { busyTimer = null; if (busyCount > 0) { document.body.dataset.busy = "1"; status(label); } }, 200);
  try { return await p; } finally {
    if (--busyCount === 0) { if (busyTimer) clearTimeout(busyTimer); busyTimer = null; delete document.body.dataset.busy; status(""); }
    markSettled();
  }
}
const status = (t: string) => { const e = document.getElementById("busy"); if (e) e.textContent = t; };
let frontierRunning = false;

/* ---------------- state ---------------- */

type Target = { kind: "qr"; version: number; level: QrEcLevel; form: Form } | { kind: "bytes"; bytes: number; form: Form };
interface Hints { pin: string[]; forbid: (string | number)[]; order: string[] | null; maxLossClass: LossClass; preferWindowOverSeries: boolean }
interface LiftReply { ok: boolean; refusal: string | null; report: LiftReport; model: CycleYear | null; untouchedKinds: Kinds | null; inputReduced: boolean; inputEntries: number }
interface Card { model: CycleYear; card: Uint8Array; bundle: string }

const st = {
  source: { key: "sample:power-tracker", label: "", text: "" },
  strict: false,
  allow: new Set<AllowGroup>(),
  groupsSeen: new Set<AllowGroup>(),
  lift: null as LiftReply | null,
  target: { kind: "qr", version: 22, level: "L", form: "viewer" } as Target,
  hints: { pin: [], forbid: [], order: null, maxLossClass: 5, preferWindowOverSeries: false } as Hints,
  steps: null as Step[] | null, // an explicit plan to replay
  plan: null as PlanResult | null,
  planned: -1, // the frontier index of the planner's choice
  selected: -1, // the frontier index shown
  card: null as Card | null,
  /** The background search for the rest of the frontier. */
  frontierNote: null as { found: number; smallest: number; done: boolean } | null,
};

const CLASS_TEXT: Record<LossClass, string> = {
  0: "nothing: a label that only repeats its code",
  1: "display text and how a value was entered; the codes stay",
  2: "numeric resolution, and the day or month of dates before the window",
  3: "distinctions within a scale (flow amounts, pain or mood levels), codes merged into a parent",
  4: "explicit negatives, then whole series",
  5: "the oldest days of the record",
};
const className = (c: number) => (c < 0 ? "none" : LOSS_CLASSES[c as LossClass].split(":")[0]);
const targetOf = (t: Target) => (t.kind === "qr" ? { version: t.version, level: t.level, form: t.form } : { bytes: t.bytes });
const targetBytes = (t: Target) => (t.kind === "qr" ? capacity(t.version, t.level, t.form) : t.bytes);
const qrLabel = (bytes: number) => { const lv = st.plan?.qr.level ?? "L", form = st.plan?.qr.form ?? "bare"; const v = versionFor(bytes, lv, form); return v == null ? "too large for any QR code" : `Version ${v}\u2011${lv}`; };
/** The full drop order, first dropped first (lift's priorityOrder: listed entries, then the default order). */
const fullPriority = () => priorityOrder(st.hints.order ? { priority: st.hints.order } : {});
function planHints(): object {
  const h: Record<string, unknown> = {};
  if (st.hints.pin.length) h.pin = st.hints.pin;
  if (st.hints.forbid.length) h.forbid = st.hints.forbid;
  if (st.hints.order) h.priority = st.hints.order;
  if (st.hints.maxLossClass < 5) h.maxLossClass = st.hints.maxLossClass;
  if (st.hints.preferWindowOverSeries) h.preferWindowOverSeries = true;
  if (st.steps) h.steps = st.steps;
  return h;
}
const stepOnly = (s: Step): Step => ({ kind: s.kind, scope: s.scope, ...(s.component ? { component: s.component } : {}), ...(s.param != null ? { param: s.param } : {}) });
/** The plain-language text of a lift reason code (fit/src/reasons.ts; lift's own text if the page does not know it yet). */
const reasonText = (r: string) => REASON_TEXT[r] ?? REASONS[r]?.text ?? r;
const codeText = (c?: { system?: string; code?: string; display?: string; text?: string }) => (c ? c.display ? `${c.display} (${c.code})` : c.code ?? c.text ?? "" : "");

/* ---------------- starting points ---------------- */

const VARIANT_NAMES = [
  "alternate codings beside the carried one", "times of day on per-day facts", "unrelated resources and performers",
  "entered-in-error rows", "a preliminary and a cancelled fact", "a fact with dataAbsentReason", "a modifierExtension and a comparator",
  "a second patient with a fact",
  "blood pressure with the diastolic missing on some readings", "heart rate in {beats}/min and height in m",
  "a vital-signs panel 85353-1 pointing at the readings", "blood pressure with a value of its own, and one in kPa",
];
/** The sample a variant reshapes: the vital-sign variants need the record that has vital signs. */
const variantBase = (name: string) => (/blood pressure|heart rate|vital-signs/.test(name) && SAMPLES.some((s) => s.name === "vitals-follow-up") ? "vitals-follow-up" : "copper-iud");
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
async function sampleText(name: string): Promise<string> {
  const s = SAMPLES.find((x) => x.name === name)!;
  const stream = new Blob([fromB64(s.gz)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
async function startingText(key: string): Promise<{ text: string; label: string }> {
  const [kind, name] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "sample") return { text: await sampleText(name), label: `the synthetic sample "${name}"` };
  const v = VARIANTS.find((x) => x.name === name)!;
  const base = variantBase(name);
  const b = v.make(JSON.parse(await sampleText(base)), 1);
  return { text: JSON.stringify(b), label: `the "${base}" sample with ${name}` };
}

/* ---------------- the page ---------------- */

function shell(): string {
  const samples = SAMPLES.map((s) => `<option value="sample:${esc(s.name)}">${esc(s.name)}: ${esc(sampleTitle(s.title))}</option>`).join("");
  const variants = VARIANT_NAMES.filter((n) => VARIANTS.some((v) => v.name === n)).map((n) => `<option value="variant:${esc(n)}">${esc(variantBase(n))} with ${esc(n)}</option>`).join("");
  return `<div class="pagehead"><h1>Fit a FHIR Bundle</h1>
<p class="lede">Read a FHIR Bundle of cycle tracking into the cycle-year model, see what happens to each resource, then reduce the record step by step until it fits the QR code you choose.</p>
<p>Everything runs in this browser; nothing is uploaded. The lifting and the planning are experimental: <a href="../codecs/cycle-year/lift/">how they work and what they promise</a>.</p></div>
<p class="busy" id="busy" role="status" aria-live="polite"></p>

<section id="input" aria-labelledby="input-h"><h2 id="input-h">1. The Bundle</h2>
<label for="start">Start from</label>
<select id="start"><optgroup label="Synthetic samples">${samples}</optgroup><optgroup label="Awkward variants, to see the report at work">${variants}</optgroup><option value="pasted">A Bundle I paste or drop</option></select>
<div id="restore-box"></div>
<div class="paste" id="paste-box" hidden>
<label for="paste">Paste a FHIR Bundle (JSON), or drop a .json file anywhere on this page</label>
<textarea id="paste" rows="6" spellcheck="false"></textarea>
<p class="actions"><button type="button" id="read">Read this Bundle</button> <label class="button small file">Choose a file<input type="file" id="file" accept=".json,application/json,application/fhir+json"></label></p>
</div>
<p class="note" id="source-line"></p>
</section>

<section id="report" aria-labelledby="report-h"><h2 id="report-h">2. What the model carries</h2><div id="report-body"><p>Reading…</p></div></section>

<section id="target" aria-labelledby="target-h"><h2 id="target-h">3. The target</h2><div id="target-body"></div></section>

<section id="plan" aria-labelledby="plan-h"><h2 id="plan-h">4. The plan</h2><div id="plan-body"></div></section>

<section id="result" aria-labelledby="result-h"><h2 id="result-h">5. The card</h2><div id="result-body"></div></section>

<section id="rules" aria-labelledby="rules-h"><h2 id="rules-h">6. Change how it is reduced</h2>
<p>The planner takes the step that loses least first: nothing, then presentation, precision, scale, omission and, last, the window. Rules narrow its choices; the plan is worked out again on every change.</p>
<details id="rules-box"><summary id="rules-summary">Rules</summary><div id="rules-body"></div></details></section>`;
}

/* ---------------- 2. the lift report ---------------- */

function reportHtml(l: LiftReply): string {
  const r = l.report;
  const total = r.counts.exact + r.counts.changed + r.counts.excluded;
  const win = r.window ? `<p>Tracking window: from ${esc(r.window.start)}, ${num.format(r.window.days)} days (${r.window.from === "facts" ? "the span of the dated facts; the Bundle has no window Observation" : r.window.from === "caller" ? "set by the caller" : "from the Bundle's window Observation"}).</p>` : "";
  const counts = `<ul class="counts" id="counts">
<li><b>${num.format(r.counts.exact)}</b> carried exactly</li>
<li><b>${num.format(r.counts.changed)}</b> carried with a named change</li>
<li><b>${num.format(r.counts.excluded)}</b> left out, each with a reason</li></ul>
<p class="note">${num.format(total)} resources in the Bundle${r.bundle.length ? `; at the Bundle level: ${r.bundle.map((n) => esc(reasonText(n.reason))).join("; ")}` : ""}.</p>`;
  const reduced = l.model?.reduced && l.inputReduced ? `<p class="reduced-note" id="input-reduced"><b>This record was already reduced to fit</b> before it reached this page: values may be coarser than logged, and some tracked series may be absent. Reducing it further adds to that; the card stays marked as reduced.</p>` : "";
  const groups = [...st.groupsSeen];
  const blocked = r.blocked.length ? blockedHtml(l) : "";
  const allowBox = groups.length ? `<fieldset class="allow" id="allow"><legend>Leave out items that would change meaning</legend>
<p class="note">Allowing a group never carries the item with the troublesome element ignored: the item is left out, and the report says so.</p>
${groups.map((g) => `<label class="check"><input type="checkbox" data-allow="${g}"${st.allow.has(g) ? " checked" : ""}> <span><b>Allow ${esc(g)}</b>. ${esc(ALLOW_MEANS[g])} <span class="note">Covers ${esc(ALLOW_GROUPS[g])}.</span></span></label>`).join("")}</fieldset>` : "";
  const strict = `<label class="check"><input type="checkbox" id="strict"${st.strict ? " checked" : ""}> <span><b>Strict</b>: refuse the Bundle if anything at all would be changed or left out.</span></label>`;
  const refused = !l.ok ? `<div class="refused" role="alert" id="refused"><p><b>Not read.</b> ${esc(refusalText(l))}</p></div>` : "";
  return `${refused}${blocked}${allowBox}${reduced}${l.ok ? win + counts : ""}${strict}${l.ok ? byReason(l) : ""}`;
}
const ALLOW_MEANS: Record<AllowGroup, string> = {
  retracted: "Allowing it leaves the retracted rows out, which is what a receiver should do with them anyway.",
  "not-final": "Allowing it leaves out facts that are not settled, amended or corrected ones included.",
  negated: "Allowing it leaves out procedures recorded as not done.",
  "data-absent": "Allowing it leaves out facts recorded as missing.",
  modifier: "Allowing it leaves out each resource carrying an element that changes its meaning. A name with a use is left out on its own; a Patient marked inactive, deceased or linked is left out whole, so the card carries no name and no birth date.",
  "other-subject": "Allowing it leaves out facts about someone or something else.",
  qualified: "Allowing it leaves out values that are bounds (such as less than 5) rather than measurements.",
  uncertain: "Allowing it leaves out conditions that are not confirmed (unconfirmed, provisional or differential).",
};
function refusalText(l: LiftReply): string {
  if (l.report.blocked.length) return `${num.format(l.report.blocked.length)} item${l.report.blocked.length === 1 ? "" : "s"} would change what other data mean if left out silently. Allow their group below to leave them out, or fix the Bundle.`;
  return l.refusal ?? "The Bundle was refused.";
}
function blockedHtml(l: LiftReply): string {
  const byGroup = new Map<string, typeof l.report.blocked>();
  for (const b of l.report.blocked) { const g = REASONS[b.reason]?.group ?? "?"; byGroup.set(g, [...(byGroup.get(g) ?? []), b]); }
  return `<div class="blocked" id="blocked"><h3>Items that change meaning</h3>${[...byGroup].map(([g, items]) => `<p><b>${esc(g)}</b>: ${num.format(items.length)} item${items.length === 1 ? "" : "s"}</p>
<div class="tablewrap"><table class="items"><thead><tr><th>Resource</th><th>Code</th><th>Date</th><th>Element</th></tr></thead><tbody>${items.slice(0, 20).map((b) => {
    const res = l.report.resources.find((x) => x.at === b.at);
    return `<tr><td class="rt">${esc(res?.resourceType ?? "")} <span class="note">entry ${esc(b.at)}</span></td><td data-label="Code">${esc(codeText(res?.code))}</td><td data-label="Date" class="d">${esc(res?.date ?? "")}</td><td data-label="Element">${esc(b.path)}: ${esc(reasonText(b.reason))}${b.detail ? ` (${esc(b.detail)})` : ""}</td></tr>`;
  }).join("")}</tbody></table></div>${items.length > 20 ? `<p class="note">and ${num.format(items.length - 20)} more</p>` : ""}`).join("")}</div>`;
}
function byReason(l: LiftReply): string {
  const r = l.report;
  const section = (outcome: "changed" | "excluded", title: string) => {
    const res = r.resources.filter((x) => x.outcome === outcome);
    if (!res.length) return "";
    const reasons = new Map<string, typeof res>();
    for (const x of res) for (const reason of new Set(x.notes.map((n) => n.reason))) reasons.set(reason, [...(reasons.get(reason) ?? []), x]);
    const blocks = [...reasons].sort((a, b) => b[1].length - a[1].length).map(([reason, items]) => {
      const rows = items.slice(0, 50).map((x) => {
        const n = x.notes.find((y) => y.reason === reason)!;
        return `<tr><td class="rt">${esc(x.resourceType)}</td><td data-label="Code">${esc(codeText(x.code))}</td><td data-label="Date" class="d">${esc(x.date ?? "")}</td><td data-label="Where">${esc(n.path)}${n.detail ? ` (${esc(n.detail)})` : ""}</td></tr>`;
      }).join("");
      return `<details class="reason"${items.length <= 5 ? " open" : ""}><summary><b>${esc(reasonText(reason))}</b>: ${num.format(items.length)} resource${items.length === 1 ? "" : "s"}</summary>
<div class="tablewrap"><table class="items"><thead><tr><th>Resource</th><th>Code</th><th>Date</th><th>Where</th></tr></thead><tbody>${rows}</tbody></table></div>${items.length > 50 ? `<p class="note">and ${num.format(items.length - 50)} more</p>` : ""}</details>`;
    }).join("");
    return `<h3>${title}</h3>${blocks}`;
  };
  const out = section("changed", "Carried with a change") + section("excluded", "Left out");
  return out || `<p>Every resource is carried exactly: the Bundle the codec writes back says the same, apart from differences declared not to matter (entry order, ids, displays of standard codes and the like).</p>`;
}

/* ---------------- 3. the target ---------------- */

function targetHtml(): string {
  const t = st.target;
  const untouched = st.plan?.frontier[0];
  const head = untouched ? `<p class="big" id="untouched">Untouched, the card is <b>${num.format(untouched.bytes)}</b> bytes: ${untouched.version == null ? "too large for any QR code" : `Version ${untouched.version}\u2011${st.plan!.qr.level}`}${st.plan!.qr.form === "viewer" ? " with the viewer link" : ""}.</p>` : "";
  const presets = QR_LINES.filter((l) => l.version < 40).map((l) => `<button type="button" class="small" data-preset="${l.version}" aria-pressed="${t.kind === "qr" && t.version === l.version && t.level === "L"}">Version ${l.version}\u2011L<span class="note"> ${esc(l.label)}</span></button>`).join("");
  const levels = (["L", "M", "Q", "H"] as const).map((lv) => `<option${t.kind === "qr" && t.level === lv ? " selected" : ""}>${lv}</option>`).join("");
  return `${head}
<div class="presets" role="group" aria-label="Common targets">${presets}</div>
<div class="target-grid">
<fieldset><legend>Aim at</legend>
<label class="check"><input type="radio" name="tkind" value="qr"${t.kind === "qr" ? " checked" : ""}> <span>A QR code: version <input type="number" id="tver" min="1" max="40" value="${t.kind === "qr" ? t.version : 22}" aria-label="QR version"> level <select id="tlevel" aria-label="Error correction level">${levels}</select></span></label>
<label class="check"><input type="radio" name="tkind" value="bytes"${t.kind === "bytes" ? " checked" : ""}> <span>A card of at most <input type="number" id="tbytes" min="8" max="4000" value="${t.kind === "bytes" ? t.bytes : 949}" aria-label="Card bytes"> bytes</span></label>
</fieldset>
<fieldset><legend>What the QR code holds</legend>
<label class="check"><input type="radio" name="tform" value="viewer"${t.form === "viewer" ? " checked" : ""}> <span>The viewer link and the card (a phone camera opens it)</span></label>
<label class="check"><input type="radio" name="tform" value="bare"${t.form === "bare" ? " checked" : ""}> <span>The card alone, <code>shc2:/</code> and digits (for an app that reads them)</span></label>
</fieldset></div>
<p class="note" id="target-line">${t.kind === "qr" ? `Version ${t.version}-${t.level} holds ${num.format(targetBytes(t))} card bytes ${t.form === "viewer" ? "with the viewer link" : "as bare digits"}.` : `A budget of ${num.format(t.bytes)} card bytes.`} A card is the codec's output plus 3 bytes: the codec reference and a 2-byte check.</p>`;
}

/* ---------------- 4. the rules (hints) ---------------- */

/** The parts on this card in drop order, each custom series on its own: one not listed by its code takes its part's place ("custom", or "vitals" for a vital sign). */
function partsOnCard(): string[] {
  const m = st.lift?.model;
  if (!m) return [];
  const present = presentParts(m);
  const out: string[] = [];
  for (const e of fullPriority()) {
    if (e.startsWith("custom:")) { if (present.includes(e) && !out.includes(e)) out.push(e); continue; }
    if (e === "custom" || e === "vitals") { for (const c of present) if (c.startsWith("custom:") && partOf(c) === e && !fullPriority().includes(c) && !out.includes(c)) out.push(c); continue; }
    if (present.includes(e)) out.push(e);
  }
  return out;
}
function rulesHtml(): string {
  const m = st.lift?.model;
  if (!m) return `<p>Rules appear once a Bundle has been read.</p>`;
  const present = presentParts(m);
  const pins = [...present, "window", "labels"].map((p) => `<label class="check"><input type="checkbox" data-pin="${esc(p)}"${st.hints.pin.includes(p) ? " checked" : ""}> <span>${esc(partName(m, p))}</span></label>`).join("");
  const classes = ([0, 1, 2, 3, 4, 5] as LossClass[]).map((c) => `<label class="check"><input type="checkbox" data-forbid-class="${c}"${st.hints.forbid.includes(c) ? " checked" : ""}> <span><b>${c} ${esc(className(c))}</b>: ${esc(CLASS_TEXT[c])}</span></label>`).join("");
  const steps = st.hints.forbid.filter((f) => typeof f === "string") as string[];
  const order = partsOnCard();
  const orderList = order.map((p, i) => `<li data-part="${esc(p)}"><span class="pos">${i + 1}</span> <span class="pname">${esc(partName(m, p))}</span>
<span class="moves"><button type="button" class="small" data-move="up" aria-label="Drop ${esc(partName(m, p))} earlier"${i === 0 ? " disabled" : ""}>▲</button><button type="button" class="small" data-move="down" aria-label="Drop ${esc(partName(m, p))} later"${i === order.length - 1 ? " disabled" : ""}>▼</button></span></li>`).join("");
  return `<div class="rules-grid">
<fieldset><legend>Keep exact</legend><div class="checks">${pins}</div></fieldset>
<fieldset><legend>Never use these kinds of step</legend><div class="checks">${classes}</div>
${steps.length ? `<p class="note">Steps you ruled out:</p><ul class="forbidden">${steps.map((s) => `<li><code>${esc(s)}</code> <button type="button" class="small" data-unforbid="${esc(s)}">Allow again</button></li>`).join("")}</ul>` : `<p class="note">To rule out a single step, use "Don't use" in the plan's table.</p>`}</fieldset>
<fieldset><legend>Order in which series are dropped</legend><p class="note">First dropped at the top. The order also weighs the finer steps on each series.</p><ol class="order" id="order">${orderList}</ol>
${st.hints.order ? `<p><button type="button" class="small" id="order-reset">Back to the default order</button></p>` : ""}</fieldset>
<fieldset><legend>How far to go</legend>
<label for="maxclass">At most</label> <select id="maxclass">${([0, 1, 2, 3, 4, 5] as LossClass[]).map((c) => `<option value="${c}"${st.hints.maxLossClass === c ? " selected" : ""}>${c} ${esc(className(c))}</option>`).join("")}</select>
<label class="check"><input type="checkbox" id="prefer-window"${st.hints.preferWindowOverSeries ? " checked" : ""}> <span>Shorten the window before dropping a series</span></label></fieldset>
</div>
<details class="advanced" id="advanced"><summary>The plan and rules as JSON</summary>
<p class="note">Edit and apply. With a <code>steps</code> list the page replays exactly those steps; without it the planner chooses.</p>
<textarea id="json" rows="10" spellcheck="false" aria-label="The target, rules and steps as JSON">${esc(advancedJson())}</textarea>
<p class="actions"><button type="button" class="small" id="json-apply">Apply</button> <span class="note" id="json-status" role="status"></span></p></details>`;
}
function advancedJson(): string {
  const h = planHints() as Record<string, unknown>;
  delete h.steps;
  const steps = st.steps ?? st.plan?.frontier[st.selected]?.steps.map(stepOnly) ?? [];
  return JSON.stringify({ target: targetOf(st.target), hints: h, steps }, null, 1);
}

/* ---------------- 5. the plan ---------------- */

function planHtml(): string {
  const r = st.plan;
  if (!r) return `<p>The plan appears once a Bundle has been read.</p>`;
  const pt = r.frontier[st.selected] ?? r.frontier[r.frontier.length - 1];
  const start = r.frontier[0];
  const limit = r.target;
  const met = pt.bytes <= limit;
  const smallest = r.frontier[r.frontier.length - 1];
  const head = st.steps ? `<p class="note">Replaying an explicit plan of ${st.steps.length} step${st.steps.length === 1 ? "" : "s"}. <button type="button" class="small" id="replan">Let the planner choose again</button></p>`
    : !r.met ? `<div class="refused" role="alert" id="unreachable"><p><b>The target cannot be reached with these rules.</b> The smallest card they allow is ${num.format(smallest.bytes)} bytes (QR ${qrLabel(smallest.bytes)}), against ${num.format(limit)} for the target. At that point the card still holds: ${esc(remaining(smallest))}. Relax a rule (section 6), or aim at a larger code.</p></div>`
    : st.selected !== st.planned ? `<p class="note">Showing point ${st.selected} of the frontier, which you chose; the planner's choice for the target is point ${st.planned}. <button type="button" class="small" id="to-planned">Back to the planner's choice</button></p>`
    : start.bytes <= limit ? `<p class="big" id="fits-as-is"><b>Fits as it is: no reduction step is needed.</b> The untouched card, ${num.format(start.bytes)} bytes, is within the target of ${num.format(limit)}.${st.lift && !lostNothing(liftLoss(st.lift.report)) ? ` What reading the Bundle left out or changed is still not on it (section 2, and below the card).` : ""}</p>` : `<p>The planner's choice: the first point on the frontier that fits, after ${pt.steps.length} step${pt.steps.length === 1 ? "" : "s"}.</p>`;
  // the planner's choice: lift's own rows (explainRows); another point: the same columns from its steps
  const ex = explainRows(r);
  const stepRows = st.selected === st.planned ? ex.steps.map((x) => ({ n: x.n, id: x.id, step: x.step, lossClass: x.lossClass, className: x.className, lost: x.lost, before: x.before, after: x.after }))
    : pt.steps.map((x, i) => ({ n: i + 1, id: x.id, step: x as Step, lossClass: x.lossClass, className: className(x.lossClass), lost: x.lost, before: x.before, after: x.bytes }));
  // each step by what it loses, in words; its id (such as grid(sleep, 30)) under it as the exact reference
  const rows = stepRows.map((s) => `<tr><td class="n">${s.n}</td><td class="step"><span class="title">${esc(stepTitle({ ...s.step, lost: s.lost }, st.lift?.model))}</span> <code class="id">${esc(s.id)}</code></td><td data-label="Kind of loss"><span class="cls cls-${s.lossClass}">${s.lossClass} ${esc(s.className)}</span></td><td class="n" data-label="Card bytes">${num.format(s.before)} → ${num.format(s.after)}</td><td data-label="QR">${esc(qrLabel(s.after))}</td><td>${st.steps ? "" : `<button type="button" class="small" data-forbid="${esc(s.id)}">Don't use</button>`}</td></tr>`).join("");
  const lossy = pt.steps.some((x) => x.lossClass > 0);
  const table = `<div class="tablewrap"><table class="plan" id="plan-table"><thead><tr><th class="n">#</th><th>What the step loses</th><th>Kind of loss</th><th class="n">Card bytes</th><th>QR</th><th><span class="sr">Rule out</span></th></tr></thead>
<tbody><tr class="start"><td class="n">0</td><td>(untouched)</td><td class="empty">–</td><td class="n" data-label="Card bytes">${num.format(start.bytes)}</td><td data-label="QR">${esc(qrLabel(start.bytes))}</td><td class="empty"></td></tr>${rows}</tbody></table></div>
<p class="note">${met ? `${num.format(pt.bytes)} of ${num.format(limit)} card bytes.` : `${num.format(pt.bytes)} card bytes, over the target of ${num.format(limit)}.`} A step can make the card larger by itself when it only pays off with a later one; every size here is measured by encoding the card, not estimated.</p>
${lossy ? `<p class="receiver" id="receiver"><b>What a receiver learns:</b> the card carries one flag, reduced (the Bundle tag SUBSETTED). The steps above are this page's record and are not in the card, so a receiver learns only that values may be coarser than logged and that some tracked series may be absent, not which.</p>` : ""}
<p><button type="button" class="small" id="open-rules">Change how it is reduced</button></p>`;
  return head + table + `<div id="frontier-box">${frontierHtml()}</div>`;
}
function frontierHtml(): string {
  const r = st.plan;
  if (!r) return "";
  const n = st.frontierNote;
  const note = n && !n.done ? `<p class="note" id="frontier-note" role="status">Looking for smaller versions: ${num.format(n.found)} found so far, the smallest ${num.format(n.smallest)} bytes…</p>`
    : `<p class="note" id="frontier-note" role="status" data-done="1">${num.format(r.frontier.length)} versions, from ${num.format(r.frontier[0].bytes)} bytes down to ${num.format(r.frontier[r.frontier.length - 1].bytes)}.</p>`;
  return `<h3>Smaller and larger versions of this card</h3>
<p class="note" id="axes">Up: card bytes. Across: loss, the steps' loss units added up (a step counts more the coarser it is and the later its series comes in the drop order; the window counts 1 per 30 days).</p>
<p class="note">Each point applies all the steps before it. Select a point to see its card, or move with the arrow keys or Previous and Next.</p>
${note}${frontierChart(r, st.selected, st.planned, qrLabel, 0, (i) => { const s = r.frontier[i]?.steps.at(-1); return s ? stepTitle(s, st.lift?.model) : ""; })}${pointNavHtml()}`;
}
/** Previous and next point, for points drawn on top of one another and for touch screens. */
function pointNavHtml(): string {
  const r = st.plan;
  if (!r) return "";
  const i = Math.min(st.selected, r.frontier.length - 1), p = r.frontier[i];
  const last = p.steps[p.steps.length - 1];
  const what = last ? `last step: ${stepTitle(last, st.lift?.model)}` : "untouched";
  return `<div class="pointnav" role="group" aria-label="Move between points"><button type="button" class="small" id="pt-prev"${i <= 0 ? " disabled" : ""}><span aria-hidden="true">◀</span> Previous point</button>
<p class="note" id="pt-readout" aria-live="polite">Point ${i} of ${r.frontier.length - 1}${i === st.planned ? ", the planner's choice" : ""}: ${num.format(p.bytes)} bytes, ${esc(qrLabel(p.bytes))}; ${esc(what)}</p>
<button type="button" class="small" id="pt-next"${i >= r.frontier.length - 1 ? " disabled" : ""}>Next point <span aria-hidden="true">▶</span></button></div>`;
}
/** Redraw only the frontier (as points arrive), keeping the keyboard focus on the same point. */
function drawFrontier() {
  const box = document.getElementById("frontier-box");
  if (!box || !st.plan) return;
  const focusIdx = box.contains(document.activeElement) ? document.activeElement?.getAttribute("data-point") : null;
  const navFocus = box.contains(document.activeElement) && document.activeElement?.id ? document.activeElement.id : null;
  box.innerHTML = frontierHtml();
  bindChart(box, (i) => void selectPoint(i));
  if (focusIdx != null) box.querySelector<HTMLElement>(`[data-point="${focusIdx}"]`)?.focus();
  else if (navFocus) document.getElementById(navFocus)?.focus();
  writeUrl();
  document.body.dataset.ready = String(Number(document.body.dataset.ready ?? 0) + 1);
}
function remaining(p: Point): string {
  const m = st.lift?.model;
  if (!m) return "";
  const omitted = new Set(p.steps.filter((s) => s.kind === "omit").map((s) => s.scope));
  const left = presentParts(m).filter((x) => !omitted.has(x)).map((x) => partName(m, x));
  return left.length ? left.join(", ") : "nothing but the window";
}

/* ---------------- 6. the result ---------------- */

function resultHtml(): string {
  const c = st.card, r = st.plan;
  if (!c || !r || !st.lift?.model) return `<p>The card appears once a plan has been made.</p>`;
  const form = st.target.form, level = st.target.kind === "qr" ? st.target.level : "L";
  let qr = null;
  try { qr = form === "viewer" ? toViewerQr(c.card, { ecLevel: level, maxVersion: 40 }) : toQr(c.card, { ecLevel: level, maxVersion: 40 }); } catch { qr = null; }
  const digits = bytesToDigits(c.card);
  const root = new URL("../", location.href).href.replace(/#.*$/, "");
  const bundleBytes = new TextEncoder().encode(c.bundle).length;
  const received = JSON.parse(c.bundle);
  const entries = (received.entry ?? []).length;
  const pt = r.frontier[Math.min(st.selected, r.frontier.length - 1)];
  const taken = (pt?.steps ?? []).map((s) => ({ kind: s.kind, scope: s.scope, title: stepTitle(s, st.lift!.model) }));
  const rows = compare(st.lift.model, c.model, taken).map((x) => `<tr${x.changed ? ' class="changed"' : ""}><th scope="row">${esc(x.name)}</th><td data-label="Before">${x.before == null ? "–" : esc(x.before)}</td><td data-label="After">${x.after == null ? (x.before == null ? "–" : "<b>dropped</b>") : x.changed ? `<b>${esc(x.after)}</b>` : esc(x.after)}${x.by.length ? `<span class="by">Lost: ${x.by.map(esc).join("; ")}</span>` : ""}</td></tr>`).join("");
  const kept = presentParts(c.model).map((p) => partName(c.model, p));
  const dropped = presentParts(st.lift.model).filter((p) => !presentParts(c.model).includes(p)).map((p) => partName(st.lift!.model!, p));
  const words = completeness(liftLoss(st.lift.report), !!c.model.reduced, (pt?.steps ?? []).some((s) => s.lossClass > 0), reasonText);
  // the receiver's Bundle against the untouched card's, kind by kind; and the Bundle given against both
  const diff = st.lift.untouchedKinds ? entryDiff(st.lift.untouchedKinds, entryKinds(received)) : null;
  const given = st.lift.inputEntries;
  const entryNote = diff && (diff.lines.length || given !== diff.total[0])
    ? `<div id="entry-note"><p>The Bundle ${st.source.key === "pasted" ? "you gave" : "read in section 1"} has ${num.format(given)} entries; untouched, the card gives back ${num.format(diff.total[0])}${given !== diff.total[0] ? " (section 2 says what reading it left out, merged or added)" : ""}${diff.lines.length ? `; this card gives back ${num.format(diff.total[1])}. The difference, by kind of entry:` : "."}</p>
${diff.lines.length ? `<ul class="dense">${diff.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}</div>` : "";
  return `<div class="result-top">
<div class="qrbox">${qr ? `<div class="qr" role="img" aria-label="QR code, Version ${qr.version}-${level}, holding this card">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` : `<p>No QR code at level ${level} holds this card.</p>`}</div>
<div><p class="big">A card of <b id="result-bytes">${num.format(c.card.length)}</b> bytes${qr ? `: Version ${qr.version}\u2011${level}${form === "viewer" ? " with the viewer link" : ""}` : ""}.</p>
<p class="actions"><a class="button primary" id="open-viewer" href="../view/#shc2:/${digits}">Open this card in the viewer</a></p>
${shareHtml("copy-link", toLinkText(c.card, root + "#"), (form === "viewer" ? VIEWER + SCHEME : SCHEME).length + digits.length)}</div></div>
<h3>What the card holds</h3>
<p id="summary-line">Window ${esc(c.model.start)}, ${num.format(c.model.days)} days. ${kept.length ? `Carried: ${esc(kept.join(", "))}.` : "No series carried."}${dropped.length ? ` Dropped: ${esc(dropped.join(", "))}.` : ""}</p>
${words.notCarried ? `<div id="not-carried"><p>${esc(words.notCarried.lead)}</p><ul class="dense">${words.notCarried.items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><p>${esc(words.notCarried.tail)}</p></div>` : ""}${words.changed ? `<p id="lift-changed">${esc(words.changed)}</p>` : ""}
<p id="reduced-mark">${esc(words.flag)}</p>
<h3>Before and after the reduction steps</h3>
<p class="note">Before: the record as read from the Bundle, untouched. After: this card.</p>
<div class="tablewrap"><table class="compare" id="compare"><thead><tr><th>Part</th><th>Before</th><th>After</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="note">A changed row says "(changed)" after its name, its new value is in bold, and what the steps lost from it is listed under it, after "Lost:". "Dropped" means the card no longer says anything about that part, which is not the same as "none".</p>
<h3>The Bundle a receiver gets</h3>
<p>The viewer and any other reader turn the card back into this FHIR Bundle.</p>
${entryNote}
${fhirJsonActions("fit-json", entries, bundleBytes)}`;
}
/* ---------------- actions ---------------- */

/** `keepRules`: the rules came with the address (a reload or a shared link) and apply to this Bundle; otherwise a new Bundle starts with none. */
async function readSource(keepRules = false) {
  // a new Bundle: anything still planning for the old one is dropped and stopped
  planSeq++; frontierRunning = false; st.frontierNote = null; void ask("abort");
  st.lift = null; st.plan = null; st.card = null;
  if (!keepRules) {
    st.steps = null; pendingPoint = null;
    st.groupsSeen = new Set(); st.allow = new Set(); st.hints.pin = []; st.hints.forbid = []; st.hints.order = null;
  } else st.groupsSeen = new Set(st.allow);
  document.getElementById("restore-note")?.remove();
  document.getElementById("source-line")!.textContent = `Reading ${st.source.label}…`;
  await runLift();
}
let liftSeq = 0;
async function runLift() {
  const mine = ++liftSeq;
  let l: LiftReply;
  try {
    l = await busy(ask<LiftReply>("lift", { text: st.source.text, options: { strict: st.strict, allow: [...st.allow] } }), "Reading the Bundle…");
  } catch (e) {
    if (mine !== liftSeq) return;
    document.getElementById("report-body")!.innerHTML = `<p class="refused" role="alert">${esc((e as Error).message)}</p>`;
    document.getElementById("source-line")!.textContent = `Could not read ${st.source.label}.`;
    st.lift = null; st.plan = null; st.card = null; drawAll();
    return;
  }
  if (mine !== liftSeq) return; // another Bundle was chosen meanwhile
  for (const b of l.report.blocked) { const g = REASONS[b.reason]?.group; if (g) st.groupsSeen.add(g); }
  st.lift = l;
  const n = l.report.counts.exact + l.report.counts.changed + l.report.counts.excluded;
  document.getElementById("source-line")!.textContent = `Read ${st.source.label}: ${num.format(n)} resources, ${num.format(new TextEncoder().encode(st.source.text).length)} bytes of JSON.`;
  document.getElementById("report-body")!.innerHTML = reportHtml(l);
  if (!l.ok) { st.plan = null; st.card = null; drawAll(); return; }
  await runPlan();
}
let planTimer: ReturnType<typeof setTimeout> | null = null;
let planSeq = 0;
function schedulePlan() {
  if (planTimer) clearTimeout(planTimer);
  planTimer = setTimeout(() => { planTimer = null; void runPlan(); }, 250);
  markSettled();
}
/**
 * Two calls. First the plan up to the target (hints.frontier false): the answer, shown at once.
 * Then, in the background, the rest of the frontier down to the smallest card, with an inline
 * note in the frontier section and points added to the chart as they arrive. Every plan has a
 * number; replies and progress from an older plan are dropped, and a newer plan aborts it in the worker.
 */
async function runPlan() {
  if (!st.lift?.ok) return;
  const mine = ++planSeq;
  frontierRunning = false;
  let first: any;
  try {
    first = await busy(ask("plan", { target: targetOf(st.target), hints: { ...planHints(), frontier: false } }), "Finding the plan…");
  } catch (e) {
    if (mine !== planSeq || e instanceof Aborted) return;
    st.plan = null; st.card = null;
    document.getElementById("plan-body")!.innerHTML = `<p class="refused" role="alert">The planner stopped: ${esc((e as Error).message)}</p>`;
    return;
  }
  if (mine !== planSeq) return; // a newer plan is on its way
  const r: PlanResult = first.result;
  st.plan = r;
  st.planned = st.steps ? r.frontier.length - 1 : plannedIndex(r);
  st.selected = st.planned;
  st.card = { model: r.model, card: first.card, bundle: first.bundle };
  // the frontier is complete when the search ran to the smallest card (target out of reach) or replayed explicit steps
  const more = !st.steps && r.met;
  st.frontierNote = more ? { found: r.frontier.length, smallest: r.frontier[r.frontier.length - 1].bytes, done: false } : null;
  frontierRunning = more;
  drawAll();
  if (!more) { restorePoint(); return; }
  let full: any;
  try {
    let last = 0;
    full = await ask("plan", { target: targetOf(st.target), hints: planHints() }, (pr) => {
      if (mine !== planSeq || !pr.point || !st.plan) return;
      if (pr.point.bytes < st.plan.frontier[st.plan.frontier.length - 1].bytes) st.plan.frontier.push(pr.point);
      st.frontierNote = { found: st.plan.frontier.length, smallest: st.plan.frontier[st.plan.frontier.length - 1].bytes, done: false };
      if (performance.now() - last > 250) { last = performance.now(); drawFrontier(); }
    });
  } catch (e) {
    if (mine === planSeq) { frontierRunning = false; st.frontierNote = null; drawFrontier(); markSettled(); }
    return;
  }
  if (mine !== planSeq) return;
  frontierRunning = false;
  // the complete frontier; the planner's choice is the same point, so the card shown stays
  const keepSel = st.selected !== st.planned ? st.plan!.frontier[st.selected]?.steps.length : null;
  st.plan = full.result;
  st.planned = plannedIndex(full.result);
  st.selected = keepSel != null ? Math.max(0, full.result.frontier.findIndex((p: Point) => p.steps.length === keepSel)) : st.planned;
  st.frontierNote = { found: full.result.frontier.length, smallest: full.result.frontier[full.result.frontier.length - 1].bytes, done: true };
  drawFrontier();
  markSettled();
  restorePoint();
}
/** The point named in the address (a reload or a shared link), once the frontier that holds it is known. */
let pendingPoint: number | null = null;
function restorePoint() {
  const i = pendingPoint;
  pendingPoint = null;
  if (i != null && st.plan && i < st.plan.frontier.length && i !== st.selected) void selectPoint(i);
}
const plannedIndex = (r: PlanResult) => Math.max(0, r.frontier.findIndex((p) => p.steps.length === r.plan.length && p.bytes === r.card));
let pointSeq = 0;
async function selectPoint(i: number) {
  const r = st.plan;
  if (!r || i < 0 || i >= r.frontier.length || i === st.selected) return;
  st.selected = i;
  const mine = ++pointSeq, plan = planSeq;
  const d = await busy(ask("point", { steps: r.frontier[i].steps.map(stepOnly) }));
  if (mine !== pointSeq || plan !== planSeq) return;
  st.card = { model: d.model, card: d.card, bundle: d.bundle };
  drawAll(true);
}

/* ---------------- the address ---------------- */

/** The address as last written by the page: a hashchange to anything else is someone else's (a link, an edit). */
let lastHash = "";
function urlState(): FitUrlState {
  return {
    from: st.source.key, target: st.target, pin: st.hints.pin, forbid: st.hints.forbid, order: st.hints.order, maxLossClass: st.hints.maxLossClass,
    preferWindowOverSeries: st.hints.preferWindowOverSeries, allow: [...st.allow], strict: st.strict, steps: st.steps,
    point: st.plan && st.selected !== st.planned ? st.selected : pendingPoint,
  };
}
function writeUrl() {
  const h = "#" + encodeState(urlState());
  if (h !== location.hash) history.replaceState(null, "", h);
  lastHash = location.hash;
}
const knownKey = (k: string) => SAMPLES.some((s) => `sample:${s.name}` === k) || VARIANTS.some((v) => `variant:${v.name}` === k);
/** Set the page to a state from the address and read its Bundle. A pasted Bundle is never in the address: say so, and wait for it. */
async function applyState(s: FitUrlState | null) {
  const from = s && (s.from === "pasted" || knownKey(s.from)) ? s.from : "sample:power-tracker";
  if (s) {
    st.target = s.target;
    st.hints = { pin: s.pin, forbid: s.forbid, order: s.order, maxLossClass: s.maxLossClass as LossClass, preferWindowOverSeries: s.preferWindowOverSeries };
    st.steps = s.steps; st.allow = new Set(s.allow as AllowGroup[]); st.strict = s.strict; pendingPoint = s.point;
  }
  const start = document.getElementById("start") as HTMLSelectElement;
  start.value = from;
  document.getElementById("paste-box")!.hidden = from !== "pasted";
  if (from === "pasted") {
    planSeq++; liftSeq++; void ask("abort"); frontierRunning = false;
    st.source = { key: "pasted", label: "the pasted Bundle", text: "" };
    st.lift = null; st.plan = null; st.card = null; st.groupsSeen = new Set(st.allow);
    keepRulesForPaste = true;
    document.getElementById("source-line")!.innerHTML = "";
    document.getElementById("report-body")!.innerHTML = `<p>Waiting for the Bundle.</p>`;
    document.getElementById("restore-box")!.innerHTML = `<div class="refused" id="restore-note" role="status"><p><b>The Bundle is not in this address.</b> This address was made with a Bundle that was pasted or dropped on this page, and a Bundle is never put in the address, so it cannot be brought back. Paste or drop it again: the target and rules from the address are kept and used for it.</p></div>`;
    drawAll();
    return;
  }
  st.source = { key: from, ...(await startingText(from)) };
  await readSource(!!s);
}
/** Set when the address named a pasted Bundle: the next Bundle pasted keeps the address's rules. */
let keepRulesForPaste = false;

function drawAll(keepChartFocus = false) {
  const focusIdx = keepChartFocus ? document.activeElement?.getAttribute("data-point") : null;
  const navFocus = document.activeElement?.id === "pt-prev" || document.activeElement?.id === "pt-next" ? document.activeElement.id : null;
  document.getElementById("target-body")!.innerHTML = targetHtml();
  const rules = document.getElementById("rules-body")!;
  const advOpen = (document.getElementById("advanced") as HTMLDetailsElement | null)?.open;
  rules.innerHTML = rulesHtml();
  const n = st.hints.pin.length + st.hints.forbid.length + (st.hints.order ? 1 : 0) + (st.hints.maxLossClass < 5 ? 1 : 0) + (st.hints.preferWindowOverSeries ? 1 : 0) + (st.steps ? 1 : 0);
  document.getElementById("rules-summary")!.textContent = n ? `Rules: ${n} set` : "Set rules (none set: the planner's defaults)";
  if (advOpen) (document.getElementById("advanced") as HTMLDetailsElement).open = true;
  document.getElementById("plan-body")!.innerHTML = planHtml();
  document.getElementById("result-body")!.innerHTML = resultHtml();
  if (st.plan) bindChart(document.getElementById("frontier-box") ?? document.getElementById("plan-body")!, (i) => void selectPoint(i));
  if (focusIdx != null) document.querySelector<HTMLElement>(`[data-point="${focusIdx}"]`)?.focus();
  if (navFocus) { const b = document.getElementById(navFocus) as HTMLButtonElement | null; (b && !b.disabled ? b : document.querySelector<HTMLButtonElement>(".pointnav button:not([disabled])"))?.focus(); }
  writeUrl();
  if (st.card) {
    const form = st.target.form, level = st.target.kind === "qr" ? st.target.level : "L";
    let qr = null;
    try { qr = form === "viewer" ? toViewerQr(st.card.card, { ecLevel: level, maxVersion: 40 }) : toQr(st.card.card, { ecLevel: level, maxVersion: 40 }); } catch { qr = null; }
    const m = st.card.model, end = addDays(m.start, m.days - 1);
    // the saved picture's name: the record's window in ISO dates, never a name (bindShare's fifth argument)
    void bindShare(document, "copy-link", qr, [`Cycle record, ${m.start}, ${num.format(m.days)} days`, "Open with a phone camera"], `cycle-record-${m.start}_${end}-qr.png`);
    const text = st.card.bundle;
    bindFhirJson(document, "fit-json", text, "cycle-year-fitted.fhir.json");
  }
  document.body.dataset.ready = String(Number(document.body.dataset.ready ?? 0) + 1);
  markSettled();
}

/* ---------------- events ---------------- */

function wire() {
  const start = document.getElementById("start") as HTMLSelectElement;
  start.value = st.source.key;
  start.addEventListener("change", async () => {
    const box = document.getElementById("paste-box")!;
    box.hidden = start.value !== "pasted";
    if (start.value === "pasted") { (document.getElementById("paste") as HTMLTextAreaElement).focus(); return; }
    keepRulesForPaste = false;
    st.source = { key: start.value, ...(await startingText(start.value)) };
    await readSource();
  });
  document.getElementById("read")!.addEventListener("click", async () => {
    const t = (document.getElementById("paste") as HTMLTextAreaElement).value.trim();
    if (!t) return;
    st.source = { key: "pasted", label: "the pasted Bundle", text: t };
    const keep = keepRulesForPaste; keepRulesForPaste = false;
    await readSource(keep);
  });
  const fromFile = async (f: File) => {
    start.value = "pasted";
    document.getElementById("paste-box")!.hidden = false;
    st.source = { key: "pasted", label: `the file ${f.name}`, text: await f.text() };
    const keep = keepRulesForPaste; keepRulesForPaste = false;
    await readSource(keep);
  };
  document.getElementById("file")!.addEventListener("change", (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void fromFile(f); });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) void fromFile(f); });

  app.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.allow) { el.checked ? st.allow.add(el.dataset.allow as AllowGroup) : st.allow.delete(el.dataset.allow as AllowGroup); void runLift(); return; }
    if (el.id === "strict") { st.strict = el.checked; void runLift(); return; }
    if (el.name === "tkind" || el.name === "tform" || el.id === "tver" || el.id === "tlevel" || el.id === "tbytes") { readTarget(); return; }
    if (el.dataset.pin) { const p = el.dataset.pin; st.hints.pin = el.checked ? [...st.hints.pin, p] : st.hints.pin.filter((x) => x !== p); st.steps = null; schedulePlan(); return; }
    if (el.dataset.forbidClass) { const c = Number(el.dataset.forbidClass); st.hints.forbid = el.checked ? [...st.hints.forbid, c] : st.hints.forbid.filter((x) => x !== c); st.steps = null; schedulePlan(); return; }
    if (el.id === "maxclass") { st.hints.maxLossClass = Number((el as unknown as HTMLSelectElement).value) as LossClass; st.steps = null; schedulePlan(); return; }
    if (el.id === "prefer-window") { st.hints.preferWindowOverSeries = el.checked; st.steps = null; schedulePlan(); return; }
  });
  app.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    if (b.dataset.preset) { st.target = { kind: "qr", version: Number(b.dataset.preset), level: "L", form: st.target.form }; drawAll(); schedulePlan(); return; }
    if (b.dataset.forbid) { st.hints.forbid = [...st.hints.forbid, b.dataset.forbid]; st.steps = null; schedulePlan(); return; }
    if (b.dataset.unforbid) { st.hints.forbid = st.hints.forbid.filter((x) => x !== b.dataset.unforbid); schedulePlan(); return; }
    if (b.dataset.move) { move(b.closest("li")!.dataset.part!, b.dataset.move === "up" ? -1 : 1); return; }
    if (b.id === "order-reset") { st.hints.order = null; schedulePlan(); return; }
    if (b.id === "replan") { st.steps = null; schedulePlan(); return; }
    if (b.id === "to-planned") { void selectPoint(st.planned); return; }
    if (b.id === "pt-prev" || b.id === "pt-next") { void selectPoint(st.selected + (b.id === "pt-prev" ? -1 : 1)); return; }
    if (b.id === "json-apply") { applyJson(); return; }
    if (b.id === "open-rules") { const d = document.getElementById("rules-box") as HTMLDetailsElement; d.open = true; document.getElementById("rules")!.scrollIntoView({ block: "start" }); d.querySelector<HTMLElement>("summary")?.focus(); return; }
  });
}
function readTarget() {
  const kind = (document.querySelector<HTMLInputElement>("input[name=tkind]:checked")?.value ?? "qr") as "qr" | "bytes";
  const form = (document.querySelector<HTMLInputElement>("input[name=tform]:checked")?.value ?? "viewer") as Form;
  const version = Math.max(1, Math.min(40, Number((document.getElementById("tver") as HTMLInputElement).value) || 22));
  const level = (document.getElementById("tlevel") as HTMLSelectElement).value as QrEcLevel;
  const bytes = Math.max(8, Math.min(4000, Number((document.getElementById("tbytes") as HTMLInputElement).value) || 949));
  st.target = kind === "qr" ? { kind, version, level, form } : { kind, bytes, form };
  schedulePlan();
}
/** Move a part one place earlier or later among the parts on this card, keeping every other part where it is in the full order. */
function move(part: string, dir: -1 | 1) {
  const order = partsOnCard();
  const i = order.indexOf(part), j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return;
  // the card's parts, in the new order, are listed first; every part not on the card follows in the default order
  const before = order.join();
  [order[i], order[j]] = [order[j], order[i]];
  const wasDefault = !st.hints.order;
  st.hints.order = order;
  if (!wasDefault && partsOnCardDefault().join() === order.join()) st.hints.order = null;
  void before;
  st.steps = null;
  schedulePlan();
  // keep the focus on the moved part's button once the rules are drawn again
  pendingFocus = { part, dir };
}
let pendingFocus: { part: string; dir: number } | null = null;
function partsOnCardDefault(): string[] { const keep = st.hints.order; st.hints.order = null; const o = partsOnCard(); st.hints.order = keep; return o; }
function applyJson() {
  const out = document.getElementById("json-status")!;
  try {
    const j = JSON.parse((document.getElementById("json") as HTMLTextAreaElement).value);
    const t = j.target ?? {};
    const form: Form = t.form === "bare" ? "bare" : "viewer";
    st.target = typeof t.bytes === "number" ? { kind: "bytes", bytes: t.bytes, form } : { kind: "qr", version: Number(t.version ?? 22), level: (t.level ?? "L") as QrEcLevel, form };
    const h = j.hints ?? {};
    st.hints = {
      pin: Array.isArray(h.pin) ? h.pin : [], forbid: Array.isArray(h.forbid) ? h.forbid : [], order: Array.isArray(h.priority) && h.priority.length ? h.priority : null,
      maxLossClass: typeof h.maxLossClass === "number" ? h.maxLossClass : 5, preferWindowOverSeries: !!h.preferWindowOverSeries,
    };
    st.steps = Array.isArray(j.steps) && j.steps.length ? j.steps.map(stepOnly) : null;
    out.textContent = "Applied.";
    void runPlan();
  } catch (e) {
    out.textContent = `Not applied: ${(e as Error).message}`;
  }
}

/* ---------------- boot ---------------- */

async function boot() {
  const missing = missingFeatures();
  if (missing) { app.innerHTML = `<div class="pagehead"><h1>Fit a FHIR Bundle</h1></div><p class="refused" role="alert">${esc(missing)}</p>`; return; }
  app.innerHTML = shell();
  worker = new Worker("worker.js", { type: "module" });
  worker.onmessage = (e) => {
    const f = pending.get(e.data.id);
    if (!f) return;
    if (e.data.progress) { f.progress?.(e.data.progress); return; }
    pending.delete(e.data.id);
    f.done(e.data);
  };
  worker.onerror = (e) => status(`The worker stopped: ${e.message}`);
  const mods = await loadModules();
  await ask("init", { module: mods.codec, codecId: CODEC_ID });
  wire();
  // the starting point, target and rules from the address (#sample:name, the older form, included)
  await applyState(decodeState(location.hash));
  addEventListener("hashchange", () => {
    if (location.hash === lastHash) return;
    const s = decodeState(location.hash);
    if (s) void applyState(s);
  });
}
new MutationObserver(() => {
  if (!pendingFocus) return;
  const li = document.querySelector<HTMLElement>(`#order li[data-part="${CSS.escape(pendingFocus.part)}"]`);
  if (!li) return;
  const btn = li.querySelector<HTMLButtonElement>(`[data-move="${pendingFocus.dir < 0 ? "up" : "down"}"]`);
  (btn && !btn.disabled ? btn : li.querySelector<HTMLButtonElement>("[data-move]:not([disabled])"))?.focus();
  pendingFocus = null;
}).observe(app, { childList: true, subtree: true });
let lastWidth = 0;
addEventListener("resize", () => {
  const w = document.getElementById("plan-body")?.clientWidth ?? 0;
  if (!st.plan || Math.abs(w - lastWidth) < 8) return;
  lastWidth = w;
  drawFrontier();
});
void boot();
