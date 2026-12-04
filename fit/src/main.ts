/**
 * The fit page: read any FHIR Bundle of cycle tracking into the cycle-log model with a report on
 * every resource (codecs/cycle-log/lift/lift.ts), then reduce the record by named steps until it
 * fits a chosen QR code (lift/plan.ts). The lifting and planning run in a worker (worker.ts); this
 * file draws the page and keeps its state. Nothing is uploaded.
 */
import { sampleTitle } from "../../site/shared/terms.ts";
import { SAMPLES } from "../../viewer/src/generated/samples.ts";
import { VARIANTS } from "../../codecs/cycle-log/lift/variants.ts";
import { ALLOW_GROUPS, REASONS, type AllowGroup, type LiftReport } from "../../codecs/cycle-log/lift/lift.ts";
import { capacity, versionFor, type Form, type PlanResult } from "../../codecs/cycle-log/lift/plan.ts";
import { LOSS_CLASSES, presentParts, type LossClass, type Step } from "../../codecs/cycle-log/lift/steps.ts";
import { datedSpan, type CycleLog } from "../../codecs/cycle-log/model.ts";
import type { QrEcLevel } from "../../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText, toQr, toViewerQr, VIEWER } from "../../src/transport.ts";
import { qrToSvg } from "../../src/qr.ts";
import { CODEC_ID, esc, loadModules, missingFeatures, num } from "../../site/shared/runtime.ts";
import { QR_LINES } from "../../site/shared/qrfit.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { compare, partName } from "./compare.ts";
import { planRows, ruleSteps, type RowState, type Rule } from "./rules.ts";
import { allowBoxHtml, blockedHtml, byReasonHtml, codeText, countsHtml, DIFFERENCES_EXPECTED, guideBoxHtml, reasonText, refusalText, windowHtml } from "../../site/shared/lift-report.ts";
import { completeness, liftLoss } from "./carried.ts";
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
function markSettled() { if (busyCount === 0 && !planTimer && !measureTimer) document.body.dataset.settled = "1"; else delete document.body.dataset.settled; }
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

/* ---------------- state ---------------- */

type Target = { kind: "qr"; version: number; level: QrEcLevel; form: Form } | { kind: "bytes"; bytes: number; form: Form };
interface Hints { pin: string[]; forbid: (string | number)[]; order: string[] | null; maxLossClass: LossClass; preferWindowOverSeries: boolean }
interface LiftReply { ok: boolean; refusal: string | null; report: LiftReport; model: CycleLog | null; untouchedKinds: Kinds | null; inputReduced: boolean; inputEntries: number; guideCodes: boolean }
interface Card { model: CycleLog; card: Uint8Array; bundle: string }

const st = {
  source: { key: "sample:power-tracker", label: "", text: "" },
  strict: false,
  /** lift's guideCodes option: read the Period Tracking guide's codes as the project's own (offered only when the Bundle has them) */
  guide: false,
  allow: new Set<AllowGroup>(),
  groupsSeen: new Set<AllowGroup>(),
  lift: null as LiftReply | null,
  target: { kind: "qr", version: 22, level: "L", form: "viewer" } as Target,
  hints: { pin: [], forbid: [], order: null, maxLossClass: MAX_CLASS, preferWindowOverSeries: false } as Hints,
  steps: null as Step[] | null, // an explicit plan to replay
  plan: null as PlanResult | null,
  card: null as Card | null,
  /** The rules that apply to this record (the lifter's approved options, grouped: rules.ts), by key. */
  rules: new Map<string, Rule>(),
  /** The rule table as set: null for the planner's own order (the default). */
  rows: null as RowState[] | null,
  /** The planner's table: its plan's rows checked at the top, then the other rules by what they save. */
  defaultRows: [] as RowState[],
  /** Each row measured after the checked rows above it (the worker's "table"). */
  table: null as TableReply | null,
};
interface TableRow { bytes: number; saved: number; phrase: string; nothing: boolean; error: string | null }
interface TableReply { start: number; rows: TableRow[] }

/** The highest loss class (lift's LOSS_CLASSES): the address's default "at most", kept for old addresses. */
const MAX_CLASS = Math.max(...Object.keys(LOSS_CLASSES).map(Number)) as LossClass;
st.hints.maxLossClass = MAX_CLASS;
const targetOf = (t: Target) => (t.kind === "qr" ? { version: t.version, level: t.level, form: t.form } : { bytes: t.bytes });
const targetBytes = (t: Target) => (t.kind === "qr" ? capacity(t.version, t.level, t.form) : t.bytes);
const qrLabel = (bytes: number) => { const lv = st.target.kind === "qr" ? st.target.level : "L", form = st.target.form; const v = versionFor(bytes, lv, form); return v == null ? "too large for any QR code" : `Version ${v}\u2011${lv}`; };

/* ---------------- starting points ---------------- */

const VARIANT_NAMES = [
  // written differently, nothing lost
  "sleep in hours, volume in L where exact", "Patient contained in every fact", "heart rate in {beats}/min and height in m",
  "RESTful fullUrls, version-specific references (_history), each resource's own profile claimed",
  // not carried in full
  "meta bookkeeping, generated narrative, Bundle id and timestamp", "alternate codings beside the carried one", "times with fractional seconds on the flow facts",
  "unrelated resources and performers", "a sibling profile of this project claimed",
  // blocked until a group is allowed
  "entered-in-error rows", "a preliminary and a cancelled fact", "a fact with dataAbsentReason", "a modifierExtension and a comparator", "a second patient with a fact",
  // conformant
  "blood pressure with the diastolic missing on some readings",
];
/** The sample a variant is made from: one that has what the variant changes (vital signs; flow facts without times). */
const variantBase = (name: string) => (/blood pressure|heart rate|vital-signs/.test(name) && SAMPLES.some((s) => s.name === "vitals-follow-up") ? "vitals-follow-up"
  : /fractional seconds|sleep in hours/.test(name) ? "power-tracker" : "copper-iud");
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
<p class="lede">Read a FHIR Bundle of cycle tracking into the cycle-log model, see what happens to each resource, then reduce the record step by step until it fits the QR code you choose.</p>
<p>Everything runs in this browser; nothing is uploaded. The lifting and the planning are experimental: <a href="../codecs/cycle-log/lift/">how they work and what they promise</a>.</p></div>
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

<section id="plan" aria-labelledby="plan-h"><h2 id="plan-h">4. The rules</h2><div id="plan-body"></div></section>

<section id="result" aria-labelledby="result-h"><h2 id="result-h">5. The card</h2><div id="result-body"></div></section>`;
}

/* ---------------- 2. the lift report ---------------- */

function reportHtml(l: LiftReply): string {
  const r = l.report;
  const reduced = l.model?.reduced && l.inputReduced ? `<p class="reduced-note" id="input-reduced"><b>This record was already reduced to fit</b> before it reached this page: values may be coarser than logged, and some tracked series may be absent. Reducing it further adds to that; the card stays marked as reduced.</p>` : "";
  const blocked = r.blocked.length ? blockedHtml(r) : "";
  const allowBox = allowBoxHtml([...st.groupsSeen], st.allow);
  const guide = l.guideCodes || st.guide ? guideBoxHtml(st.guide) : "";
  const strict = `<label class="check"><input type="checkbox" id="strict"${st.strict ? " checked" : ""}> <span><b>Strict</b>: refuse the Bundle if anything at all would be changed or left out.</span></label>`;
  const refused = !l.ok ? `<div class="refused" role="alert" id="refused"><p><b>Not read.</b> ${esc(refusalText(r, l.refusal))}</p></div>` : "";
  return `${refused}${blocked}${allowBox}${guide}${reduced}${l.ok ? windowHtml(r) + countsHtml(r) : ""}<p class="note" id="differences-expected">${esc(DIFFERENCES_EXPECTED)}</p>${strict}${l.ok ? byReasonHtml(r) : ""}`;
}

/* ---------------- 3. the target ---------------- */

function targetHtml(): string {
  const t = st.target;
  const u = st.table?.start;
  const head = u ? `<p class="big" id="untouched">Untouched, the card is <b>${num.format(u)}</b> bytes: ${qrLabel(u)}${t.form === "viewer" ? " with the viewer link" : ""}.</p>` : "";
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

/* ---------------- 4. the rule table ---------------- */

/** A row's rule (a rule of the catalog, or the planner's own steps that match none). */
function ruleOf(r: RowState): Rule | null {
  const hit = st.rules.get(r.key);
  if (hit) return hit;
  if (!r.key.startsWith("steps:")) return null;
  const steps = ruleSteps(r, st.rules);
  const m = st.lift?.model;
  const t = (x: Step) => stepTitle({ ...x, lost: "" } as any, m);
  return { key: r.key, label: steps.length === 1 ? t(steps[0]!) : `${t(steps[0]!)}, and ${steps.length - 1} more of the same kind`, rungs: [{ key: "", label: "", steps }], main: true };
}
const rowsNow = () => st.rows ?? st.defaultRows;
function planHtml(): string {
  const rows = rowsNow(), tb = st.table;
  if (!st.lift?.ok || !tb) return `<p>The rules appear once a Bundle has been read.</p>`;
  const limit = targetBytes(st.target);
  const main = rows.map((r, i) => ({ r, i })).filter((x) => !x.r.more), more = rows.map((r, i) => ({ r, i })).filter((x) => x.r.more);
  // the size line: after the first checked row whose card fits (before the first row when the untouched card fits)
  let crossed = tb.start <= limit ? -1 : null as number | null;
  if (crossed == null) for (const { r, i } of main) if (r.on && !tb.rows[i]?.error && tb.rows[i]!.bytes <= limit) { crossed = i; break; }
  const fin = st.card?.card.length ?? tb.start;
  const marker = `<tr class="size-line" id="size-line"><td colspan="7">Fits ${esc(targetName())}: ${num.format(limit)} bytes</td></tr>`;
  const row = ({ r, i }: { r: RowState; i: number }, k: number, n: number, inMore: boolean) => {
    const rule = ruleOf(r), x = tb.rows[i];
    if (!rule || !x) return "";
    const rungs = rule.rungs.length > 1 ? ` <select data-rung="${i}" aria-label="${esc(rule.label)}: how">${rule.rungs.map((u) => `<option value="${esc(u.key)}"${u.key === r.rung ? " selected" : ""}>${esc(u.label)}</option>`).join("")}</select>`
      : rule.rungs[0]!.label ? ` <span class="rung">${esc(rule.rungs[0]!.label)}</span>` : "";
    const saved = x.error ? `<span class="refused-inline">${esc(x.error)}</span>` : x.nothing ? "nothing left to do" : x.saved < 0 ? `+${num.format(-x.saved)}` : num.format(x.saved);
    const moves = inMore ? "" : `<button type="button" class="small" data-up="${i}" aria-label="Move ${esc(rule.label)} up"${k === 0 ? " disabled" : ""}>▲</button><button type="button" class="small" data-down="${i}" aria-label="Move ${esc(rule.label)} down"${k === n - 1 ? " disabled" : ""}>▼</button>`;
    // on a phone the row is two lines: the rule with its controls, then this line in place of the four columns
    const bytes = Number.isFinite(x.bytes) ? `${num.format(x.bytes)}\u00a0B · ${qrLabel(x.bytes).replace(/ /g, "\u00a0")}` : "";
    const phone = [x.phrase, x.error ? x.error : x.nothing ? "nothing left to do" : x.saved < 0 ? `grows +${num.format(-x.saved)}` : `saves ${num.format(x.saved)}`, bytes].filter(Boolean).join(" · ");
    return `<tr class="${r.on ? "on" : "off"}" data-rule="${esc(r.key)}" data-i="${i}"><td class="n">${k + 1}</td><td class="on-cell"><label class="tap"><input type="checkbox" data-on="${i}"${r.on ? " checked" : ""} aria-label="Apply: ${esc(rule.label)}"></label></td><td class="rule">${esc(rule.label)}${rungs}</td><td class="phone-line">${esc(phone)}</td>
<td data-label="Leaves out or rounds">${esc(x.phrase || "–")}</td><td class="n" data-label="Saves">${saved}</td><td class="n" data-label="Card bytes">${Number.isFinite(x.bytes) ? num.format(x.bytes) : "–"}</td><td data-label="QR">${Number.isFinite(x.bytes) ? esc(qrLabel(x.bytes)) : "–"}</td><td class="moves">${moves}</td></tr>`;
  };
  const body = (list: { r: RowState; i: number }[], inMore: boolean) => list.map((x, k) => row(x, k, list.length, inMore) + (!inMore && crossed === x.i ? marker : "")).join("");
  const head = `<thead><tr><th class="n">#</th><th><span class="sr">Apply</span></th><th>Rule</th><th>Leaves out or rounds</th><th class="n">Saves, bytes</th><th class="n">Card bytes</th><th>QR</th><th><span class="sr">Move</span></th></tr></thead>`;
  const phoneHead = `<p class="note phone-only" id="table-phone-head">Under each rule: what it leaves out or rounds · bytes it saves · card bytes after it · QR version.</p>`;
  const which = st.rows ? `<p class="note" id="table-which">Your order. <button type="button" class="small" id="planner-order">Planner's order</button></p>` : `<p class="note" id="table-which">The planner's order.</p>`;
  const fits = tb.start <= limit ? `<p class="big" id="fits-as-is"><b>Fits as it is.</b> The untouched card, ${num.format(tb.start)} bytes, is within ${esc(targetName())}.</p>`
    : fin > limit ? `<p class="refused" id="unreachable" role="status"><b>The target cannot be reached with these rules.</b> The smallest card they allow is ${num.format(fin)} bytes, against ${num.format(limit)} for the target.</p>` : "";
  return `${fits}<p class="note" id="table-line">Rules apply in order, top to bottom, checked ones only; each row shows what it saves after the checked rows above it.</p>${which}${phoneHead}
<div class="tablewrap stacks"><table class="plan rules" id="plan-table">${head}<tbody>${crossed === -1 ? marker : ""}${body(main, false)}</tbody></table></div>
${more.length ? `<details id="more-rules"><summary>More rules (${more.length})</summary><div class="tablewrap stacks"><table class="plan rules">${head}<tbody>${body(more, true)}</tbody></table></div></details>` : ""}
<p class="note">Untouched: ${num.format(tb.start)} bytes. Now: ${num.format(fin)} bytes, ${esc(qrLabel(fin))}.</p>`;
}
const targetName = () => (st.target.kind === "qr" ? `Version ${st.target.version}\u2011${st.target.level}${st.target.form === "viewer" ? " with the viewer link" : ""}` : `${num.format(st.target.bytes)} bytes`);

/* ---------------- 5. the result ---------------- */

function resultHtml(): string {
  const c = st.card;
  if (!c || !st.table || !st.lift?.model) return `<p>The card appears once the rules have been measured.</p>`;
  const form = st.target.form, level = st.target.kind === "qr" ? st.target.level : "L";
  let qr = null;
  try { qr = form === "viewer" ? toViewerQr(c.card, { ecLevel: level, maxVersion: 40 }) : toQr(c.card, { ecLevel: level, maxVersion: 40 }); } catch { qr = null; }
  const digits = bytesToDigits(c.card);
  const root = new URL("../", location.href).href.replace(/#.*$/, "");
  const bundleBytes = new TextEncoder().encode(c.bundle).length;
  const received = JSON.parse(c.bundle);
  const entries = (received.entry ?? []).length;
  // the steps of the checked rows, each with its row's words
  const taken = rowsNow().filter((x) => x.on).flatMap((x) => { const rule = ruleOf(x); return ruleSteps(x, st.rules).map((s) => ({ kind: s.kind, scope: s.scope, title: rule?.label ?? s.kind })); });
  const rows = compare(st.lift.model, c.model, taken).map((x) => `<tr${x.changed ? ' class="changed"' : ""}><th scope="row">${esc(x.name)}</th><td data-label="Before">${x.before == null ? "–" : esc(x.before)}</td><td data-label="After">${x.after == null ? (x.before == null ? "–" : "<b>dropped</b>") : x.changed ? `<b>${esc(x.after)}</b>` : esc(x.after)}${x.by.length ? `<span class="by">Lost: ${x.by.map(esc).join("; ")}</span>` : ""}</td></tr>`).join("");
  const kept = presentParts(c.model).map((p) => partName(c.model, p));
  const dropped = presentParts(st.lift.model).filter((p) => !presentParts(c.model).includes(p)).map((p) => partName(st.lift!.model!, p));
  const words = completeness(liftLoss(st.lift.report), !!c.model.reduced, taken.length > 0, reasonText);
  // the receiver's Bundle against the untouched card's, kind by kind; and the Bundle given against both
  const diff = st.lift.untouchedKinds ? entryDiff(st.lift.untouchedKinds, entryKinds(received)) : null;
  const given = st.lift.inputEntries;
  const entryNote = diff && (diff.lines.length || given !== diff.total[0])
    ? `<div id="entry-note"><p>The Bundle ${st.source.key === "pasted" ? "you gave" : "read in section 1"} has ${num.format(given)} entries; untouched, the card gives back ${num.format(diff.total[0])}${given !== diff.total[0] ? " (section 2 says what reading it left out, merged or added)" : ""}${diff.lines.length ? `; this card gives back ${num.format(diff.total[1])}. The difference, by kind of entry:` : "."}</p>
${diff.lines.length ? `<ul class="dense">${diff.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}</div>` : "";
  const sp = datedSpan(c.model);
  const spanLine = sp ? `${esc(sp.start)} to ${esc(sp.end)} (${num.format(sp.days)} ${sp.days === 1 ? "day" : "days"})` : "No dated entries";
  const exportedLine = c.model.exportedAt ? `, exported ${esc(c.model.exportedAt.slice(0, 10))}` : "";
  return `<div class="result-top">
<div class="qrbox">${qr ? `<div class="qr" role="img" aria-label="QR code, Version ${qr.version}-${level}, holding this card">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` : `<p>No QR code at level ${level} holds this card.</p>`}</div>
<div><p class="big">A card of <b id="result-bytes">${num.format(c.card.length)}</b> bytes${qr ? `: Version ${qr.version}\u2011${level}${form === "viewer" ? " with the viewer link" : ""}` : ""}.</p>
<p class="actions"><a class="button primary" id="open-viewer" href="../view/#shc2:/${digits}">Open this card in the viewer</a></p>
${shareHtml("copy-link", toLinkText(c.card, root + "#"), (form === "viewer" ? VIEWER + SCHEME : SCHEME).length + digits.length)}</div></div>
<h3>What the card holds</h3>
<p id="summary-line">${spanLine}${exportedLine}. ${kept.length ? `Carried: ${esc(kept.join(", "))}.` : "No series carried."}${dropped.length ? ` Dropped: ${esc(dropped.join(", "))}.` : ""}</p>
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
  planSeq++; void ask("abort");
  st.lift = null; st.plan = null; st.card = null; st.table = null; st.rules = new Map(); st.defaultRows = [];
  if (!keepRules) {
    st.steps = null; st.rows = null;
    st.groupsSeen = new Set(); st.allow = new Set(); st.guide = false; st.hints.pin = []; st.hints.forbid = []; st.hints.order = null;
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
    l = await busy(ask<LiftReply>("lift", { text: st.source.text, options: { strict: st.strict, allow: [...st.allow], guideCodes: st.guide } }), "Reading the Bundle…");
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
 * The rule table. With a new record: the rules that apply (the worker's catalog), the planner's plan for the target
 * as the default rows (its steps checked, in its order), then every other rule unchecked; one measurement places the
 * unchecked rules by what they save, the larger first, and puts the small ones under "More rules". Then (and on every
 * change) the worker measures each row after the checked rows above it. Every request has a number; an older reply is
 * dropped.
 */
async function runPlan() {
  if (!st.lift?.ok) return;
  const mine = ++planSeq;
  try {
    if (!st.rules.size) {
      const c = await busy(ask<{ rules: Rule[] }>("catalog"), "Listing the rules…");
      if (mine !== planSeq) return;
      st.rules = new Map(c.rules.map((r) => [r.key, r]));
    }
    if (!st.rows || !st.defaultRows.length) {
      const first = await busy(ask("plan", { target: targetOf(st.target), hints: { frontier: false } }), "Finding the plan…");
      if (mine !== planSeq) return;
      const pr = planRows((first.result as PlanResult).plan as any, [...st.rules.values()], st.lift.model!);
      for (const x of pr.extra) st.rules.set(x.key, x);
      const used = new Set(pr.rows.map((r) => r.key));
      const rest: RowState[] = [...st.rules.values()].filter((r) => !used.has(r.key) && !r.key.startsWith("steps:")).map((r) => ({ key: r.key, rung: r.rungs[0]!.key, on: false }));
      const all = [...pr.rows, ...rest];
      const t = await busy(ask<TableReply>("table", { rows: all.map((r) => ({ steps: ruleSteps(r, st.rules), on: r.on })) }), "Measuring the rules…");
      if (mine !== planSeq) return;
      // the unchecked rules by what they save after the plan, the larger first; small ones and per-series variants under "More rules"
      const min = Math.max(10, Math.round(t.start / 100));
      const scored = rest.map((r, k) => ({ r, saved: t.rows[pr.rows.length + k]?.saved ?? 0 })).sort((a, b) => b.saved - a.saved);
      let omits = 0;
      for (const x of scored) {
        const rule = st.rules.get(x.r.key)!;
        const big = rule.main && x.saved >= min && (!x.r.key.startsWith("omit:") || ++omits <= 3);
        if (!big) x.r.more = true;
      }
      st.defaultRows = [...pr.rows, ...scored.filter((x) => !x.r.more).map((x) => x.r), ...scored.filter((x) => x.r.more).map((x) => x.r)];
    }
    await measure(mine);
  } catch (e) {
    if (mine !== planSeq || e instanceof Aborted) return;
    st.table = null; st.card = null;
    document.getElementById("plan-body")!.innerHTML = `<p class="refused" role="alert">The rules could not be measured: ${esc((e as Error).message)}</p>`;
  }
}
/** Measure the rows as set, and show them and the card they make. */
async function measure(mine = ++planSeq) {
  const rows = rowsNow();
  const t = await busy(ask<TableReply & { model?: CycleLog; card?: Uint8Array; bundle?: string }>("table", { rows: rows.map((r) => ({ steps: ruleSteps(r, st.rules), on: r.on })) }), "Measuring the rules…");
  if (mine !== planSeq) return;
  st.table = { start: t.start, rows: t.rows };
  st.card = t.model && t.card && t.bundle ? { model: t.model, card: t.card, bundle: t.bundle } : null;
  drawAll();
}
let measureTimer: ReturnType<typeof setTimeout> | null = null;
/** After a change to the table: the person's own order from now on; measured shortly after the last change. */
function tableChanged(focus?: string) {
  if (!st.rows) st.rows = st.defaultRows.map((r) => ({ ...r }));
  pendingFocus = focus ?? null;
  if (measureTimer) clearTimeout(measureTimer);
  delete document.body.dataset.settled;
  measureTimer = setTimeout(() => { measureTimer = null; void measure(); }, 150);
}
let pendingFocus: string | null = null;

/* ---------------- the address ---------------- */

/** The address as last written by the page: a hashchange to anything else is someone else's (a link, an edit). */
let lastHash = "";
function urlState(): FitUrlState {
  return {
    from: st.source.key, target: st.target, pin: st.hints.pin, forbid: st.hints.forbid, order: st.hints.order, maxLossClass: st.hints.maxLossClass,
    preferWindowOverSeries: st.hints.preferWindowOverSeries, allow: [...st.allow], strict: st.strict, guide: st.guide, steps: st.steps,
    point: null, rules: st.rows,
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
    st.steps = s.steps; st.allow = new Set(s.allow as AllowGroup[]); st.strict = s.strict; st.guide = s.guide; st.rows = s.rules;
  }
  const start = document.getElementById("start") as HTMLSelectElement;
  start.value = from;
  document.getElementById("paste-box")!.hidden = from !== "pasted";
  if (from === "pasted") {
    planSeq++; liftSeq++; void ask("abort");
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

function drawAll() {
  document.getElementById("target-body")!.innerHTML = targetHtml();
  document.getElementById("plan-body")!.innerHTML = planHtml();
  document.getElementById("result-body")!.innerHTML = resultHtml();
  // the focus follows a moved row, and stays on a switch or a rung choice that was used
  if (pendingFocus) { const el = document.querySelector<HTMLElement>(pendingFocus); (el && !(el as HTMLButtonElement).disabled ? el : el?.closest("tr")?.querySelector<HTMLElement>("button:not([disabled]), input"))?.focus(); pendingFocus = null; }
  writeUrl();
  if (st.card) {
    const form = st.target.form, level = st.target.kind === "qr" ? st.target.level : "L";
    let qr = null;
    try { qr = form === "viewer" ? toViewerQr(st.card.card, { ecLevel: level, maxVersion: 40 }) : toQr(st.card.card, { ecLevel: level, maxVersion: 40 }); } catch { qr = null; }
    const sp = datedSpan(st.card.model);
    // the saved picture's name: the record's span in ISO dates, never a name (bindShare's fifth argument)
    const cap = sp ? `Cycle record, ${sp.start}, ${num.format(sp.days)} days` : "Cycle record";
    const file = sp ? `cycle-record-${sp.start}_${sp.end}-qr.png` : "cycle-record-qr.png";
    void bindShare(document, "copy-link", qr, [cap, "Open with a phone camera"], file);
    const text = st.card.bundle;
    bindFhirJson(document, "fit-json", text, "cycle-log-fitted.fhir.json");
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
    if (el.id === "guide") { st.guide = el.checked; void runLift(); return; }
    if (el.name === "tkind" || el.name === "tform" || el.id === "tver" || el.id === "tlevel" || el.id === "tbytes") { readTarget(); return; }
    // the rule table: a switch, or a rung; a row switched on under "More rules" joins the list, at its end
    if (el.dataset.on != null) {
      const i = Number(el.dataset.on);
      tableChanged();
      const rows = st.rows!, r = rows[i]!;
      r.on = el.checked;
      if (r.on && r.more) { rows.splice(i, 1); delete r.more; const at = rows.findIndex((x) => x.more); rows.splice(at < 0 ? rows.length : at, 0, r); pendingFocus = `[data-on="${at < 0 ? rows.length - 1 : at}"]`; }
      else pendingFocus = `[data-on="${i}"]`;
      return;
    }
    if (el.dataset.rung != null) { const i = Number(el.dataset.rung); tableChanged(`[data-rung="${i}"]`); st.rows![i]!.rung = (el as unknown as HTMLSelectElement).value; return; }
  });
  app.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    if (b.dataset.preset) { st.target = { kind: "qr", version: Number(b.dataset.preset), level: "L", form: st.target.form }; drawAll(); targetChanged(); return; }
    // moving a row one place up or down among the listed rows; the focus follows it
    if (b.dataset.up != null || b.dataset.down != null) {
      const i = Number(b.dataset.up ?? b.dataset.down), dir = b.dataset.up != null ? -1 : 1;
      tableChanged();
      const rows = st.rows!, j = i + dir;
      if (j < 0 || j >= rows.length || rows[j]!.more) return;
      [rows[i], rows[j]] = [rows[j]!, rows[i]!];
      pendingFocus = `[data-${dir < 0 ? "up" : "down"}="${j}"]`;
      return;
    }
    if (b.id === "planner-order") { st.rows = null; pendingFocus = "#table-which"; void measure(); return; }
  });
}
/** A new target: the planner's order is planned again for it; a person's own order stays and its size line moves. */
function targetChanged() {
  if (st.rows) { drawAll(); return; }
  st.defaultRows = [];
  schedulePlan();
}
function readTarget() {
  const kind = (document.querySelector<HTMLInputElement>("input[name=tkind]:checked")?.value ?? "qr") as "qr" | "bytes";
  const form = (document.querySelector<HTMLInputElement>("input[name=tform]:checked")?.value ?? "viewer") as Form;
  const version = Math.max(1, Math.min(40, Number((document.getElementById("tver") as HTMLInputElement).value) || 22));
  const level = (document.getElementById("tlevel") as HTMLSelectElement).value as QrEcLevel;
  const bytes = Math.max(8, Math.min(4000, Number((document.getElementById("tbytes") as HTMLInputElement).value) || 949));
  st.target = kind === "qr" ? { kind, version, level, form } : { kind, bytes, form };
  targetChanged();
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
  // opened from the viewer with a pasted Bundle: the viewer hands the Bundle over by message once this page
  // says it is ready (same origin, from the window that opened this one); it is never stored or put in the address
  if (st.source.key === "pasted" && window.opener) {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== window.opener || ev.origin !== location.origin || ev.data?.type !== "fit-bundle" || typeof ev.data.text !== "string") return;
      removeEventListener("message", onMessage);
      (document.getElementById("paste") as HTMLTextAreaElement).value = ev.data.text;
      st.source = { key: "pasted", label: "the Bundle pasted in the viewer", text: ev.data.text };
      keepRulesForPaste = false;
      document.getElementById("restore-note")?.remove();
      void readSource(false);
    };
    addEventListener("message", onMessage);
    window.opener.postMessage({ type: "fit-ready" }, location.origin);
  }
  addEventListener("hashchange", () => {
    if (location.hash === lastHash) return;
    const s = decodeState(location.hash);
    if (s) void applyState(s);
  });
}
void boot();
