/**
 * The byte map: every byte of the card as a cell, grouped into runs of bytes the trace attributes to
 * the same category (site/shared/bytemap.ts). Hover or focus shows a one-line readout; a click, a tap,
 * Enter or Space pins a panel listing the symbols that overlap the byte. Arrow keys move between
 * bytes. Categories are told apart by their labels and by a pattern band on each cell, never by hue.
 */
import type { CycleSpan, Trace } from "../../site/shared/trace.ts";
import { categoryName, fmtBits } from "../../site/shared/trace.ts";
import { byteMap, shareLines, type ByteMap } from "../../site/shared/bytemap.ts";
import { CHECK_BYTES } from "../../src/card.ts";

const num = new Intl.NumberFormat("en-US");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hex2 = (b: number) => b.toString(16).padStart(2, "0");
const bits2 = (cost256: number) => (cost256 / 256 < 1 ? (cost256 / 256).toFixed(2) : fmtBits(cost256));
/** Number of band styles; categories take them in order of first appearance. */
const STYLES = 12;
const LABEL_MIN = 6; // a run this many bytes or wider carries its label inline

export interface ByteMapContext {
  card: Uint8Array;
  trace: Trace;
  spans: CycleSpan[];
  dateOf: (day: number) => string;
  gloss: (what: string) => string;
  codecId: number;
}

let ctx: ByteMapContext;
let map: ByteMap;
let styleOf = new Map<string, number>();
let pinned = -1;
let current = 0;

const catLabel = (cat: string) => (cat === "reference" ? "Codec reference" : cat === "check" ? "Check" : cat === "termination" ? "Range-coder termination" : categoryName(cat));
const daysText = (d: [number, number] | null) => (d ? (d[0] === d[1] ? `day ${d[0]} (${ctx.dateOf(d[0])})` : `days ${d[0]}–${d[1]}`) : "");
const cycleIndex = (day: number) => ctx.spans.find((c) => day >= c.from && day <= c.to)?.index ?? null;

export function byteMapSection(c: ByteMapContext): string {
  ctx = c;
  map = byteMap(c.trace, c.card.length - 1 - CHECK_BYTES, CHECK_BYTES);
  pinned = -1;
  current = 0;
  styleOf = new Map();
  for (const r of map.runs) if (!styleOf.has(r.cat)) styleOf.set(r.cat, styleOf.size % STYLES);
  const counts = new Map<string, number>();
  for (const b of map.bytes) counts.set(b.cat, (counts.get(b.cat) ?? 0) + 1);
  const legend = [...styleOf.keys()].map((cat) => `<li><button type="button" class="bm-key s${styleOf.get(cat)}" data-cat="${esc(cat)}" aria-pressed="false"><i aria-hidden="true"></i>${esc(catLabel(cat))} <span class="n">${num.format(counts.get(cat)!)} B</span></button></li>`).join("");
  const runs = map.runs.map((r, ri) => {
    const n = r.to - r.from + 1;
    const days = runDays(r.from, r.to);
    const label = `${catLabel(r.cat)}, byte${n > 1 ? `s ${r.from}–${r.to}` : ` ${r.from}`}${days ? `, ${daysText(days)}` : ""}`;
    let prevCycle: number | null = null;
    const cells: string[] = [];
    for (let o = r.from; o <= r.to; o++) {
      const b = map.bytes[o]!;
      const cy = b.days ? cycleIndex(b.days[0]) : null;
      const newCycle = cy != null && prevCycle != null && cy !== prevCycle;
      if (cy != null) prevCycle = cy;
      cells.push(`<button type="button" class="bm-b${newCycle ? " cy" : ""}" data-o="${o}" tabindex="${o === 0 ? 0 : -1}" aria-label="Byte ${o}, ${hex2(ctx.card[o]!)}, ${esc(catLabel(b.cat))}">${hex2(ctx.card[o]!)}</button>`);
    }
    return `<div class="bm-run s${styleOf.get(r.cat)}${n >= LABEL_MIN ? " wide" : ""}" data-cat="${esc(r.cat)}" id="bm-run-${ri}" role="group" aria-label="${esc(label)}">${n >= LABEL_MIN ? `<span class="bm-rl">${esc(label)}</span>` : `<span class="bm-rl short" aria-hidden="true">${esc(catLabel(r.cat))}</span>`}<span class="bm-cells">${cells.join("")}</span></div>`;
  }).join("");
  const jump = map.bytes.length > 120
    ? `<label class="bm-jump">Jump to <select id="bm-jump">${map.runs.map((r, ri) => ({ r, ri })).filter(({ r }) => r.to - r.from + 1 >= LABEL_MIN || r.cat === "reference" || r.cat === "check").map(({ r, ri }) => `<option value="${ri}">${esc(catLabel(r.cat))}, ${r.from === r.to ? `byte ${r.from}` : `bytes ${r.from}–${r.to}`}</option>`).join("")}</select></label>` : "";
  const term = ctx.trace.terminationBits256;
  return `<h2>3. The card, byte by byte</h2>
<p>All ${num.format(ctx.card.length)} bytes of the card. Byte 0, <code>${hex2(ctx.card[0]!)}</code>, is the codec reference: registry id ${ctx.codecId}, the module cycle-year. The last ${CHECK_BYTES}, <code>${[...ctx.card.slice(-CHECK_BYTES)].map(hex2).join(" ")}</code>, are the check: the first ${CHECK_BYTES} bytes of the SHA-256 of everything before them. The ${num.format(ctx.card.length - 1 - CHECK_BYTES)} bytes between are the codec's input, the output of one range coder; there is no header, version or length field, and the first thing coded is the coding mode (here “${esc(ctx.trace.mode)}”).</p>
<p class="note">A range coder does not give each field its own bytes. Here every coded symbol from the codec's trace is placed at its cumulative cost, and each byte is labelled with the category holding most of its 8 bits. The ${num.format(ctx.trace.symbols.length)} symbols cost ${fmtBits(map.symbolBits256)} bits and the input is ${num.format(map.inputBits256 / 256)} bits (the coder's termination ${term <= 0 ? `saves ${fmtBits(-term)}` : `adds ${fmtBits(term)}`}), so positions are scaled by ${map.scale.toFixed(4)}. Bytes at a boundary are approximate.</p>
<ul class="bm-legend" aria-label="Categories: select one to highlight its bytes">${legend}</ul>
<p class="note bm-help">Hover or move with the arrow keys for a summary of a byte; click, tap, Enter or Space to list the symbols in it. A dashed left edge marks a byte where a new cycle begins.</p>
${jump}
<p class="bm-read" id="bm-read" aria-live="polite">Byte 0: ${readout(0)}</p>
<div class="bm-map${map.bytes.length > 120 ? " tall" : ""}" id="bm-map" data-align-skip role="group" aria-label="The card's bytes">${runs}</div>
<div class="bm-panel" id="bm-panel" tabindex="-1" hidden></div>
<h3 id="check-h">Why the card ends with a check</h3>
<p>Codec inputs are not prefix-free: an input cut short can be the complete input of a different record, and the codec has no way to tell. A link pasted into a message can lose its tail. The check makes the card refuse that: a card that was cut short or altered fails it before any codec runs, except about 1 time in 65,536 (two bytes).</p>
<ul class="dense" id="bm-prefix" aria-live="polite"></ul>`;
}

function runDays(from: number, to: number): [number, number] | null {
  let a = Infinity, b = -Infinity;
  for (let o = from; o <= to; o++) { const d = map.bytes[o]!.days; if (d) { a = Math.min(a, d[0]); b = Math.max(b, d[1]); } }
  return a <= b ? [a, b] : null;
}

function readout(o: number): string {
  const b = map.bytes[o]!;
  const v = ctx.card[o]!;
  const where = o === 0 ? "the codec reference (registry id)" : b.cat === "check" ? "the check (SHA-256 of the bytes before it)" : catLabel(b.cat).toLowerCase() + (b.days ? `, ${daysText(b.days)}` : "");
  return `<b>0x${hex2(v)}</b> = <span class="mono">${v.toString(2).padStart(8, "0")}</span>; ${esc(where)}${o > 0 && b.cat !== "check" ? `; ${num.format(b.shares.length)} symbol${b.shares.length === 1 ? "" : "s"}` : ""}`;
}

function panel(o: number): string {
  const b = map.bytes[o]!;
  if (o === 0) return `<div class="bm-ph"><h3>Byte 0: <code>${hex2(ctx.card[0]!)}</code></h3><button type="button" class="small" data-bm-close>Close</button></div><p>The codec reference: registry id ${ctx.codecId}, written as a variable-length integer (ids up to 127 take one byte). It names the module that reads the rest of the card. It is not part of the range coder's output.</p>`;
  if (b.cat === "check") return `<div class="bm-ph"><h3>Byte ${o}: <code>${hex2(ctx.card[o]!)}</code></h3><button type="button" class="small" data-bm-close>Close</button></div><p>Part of the check: the last ${CHECK_BYTES} bytes are the first ${CHECK_BYTES} bytes of the SHA-256 of the ${num.format(ctx.card.length - CHECK_BYTES)} bytes before them. A reader recomputes it and refuses a card that does not match before any codec runs. It is not part of the range coder's output.</p>`;
  const lines = shareLines(ctx.trace, b.shares).map((l) => {
    if (l.kind === "one") {
      const s = l.s;
      const day = s.day >= 0 ? `<span class="note">${esc(ctx.dateOf(s.day))}</span> ` : "";
      return `<li><span class="c">${bits2(s.cost)}</span><span class="w">${day}${ctx.gloss(s.what)} ${s.cat !== b.cat || l.inByte256 + 0.5 < s.cost ? `<span class="note">${[s.cat !== b.cat ? esc(catLabel(s.cat)) : "", l.inByte256 + 0.5 < s.cost ? `${bits2(l.inByte256)} of its bits in this byte` : ""].filter(Boolean).join("; ")}</span>` : ""}</span></li>`;
    }
    const range = l.first.day >= 0 ? `days ${l.first.day} to ${l.last.day + (l.last.days ?? 1) - 1}` : `${num.format(l.count)} symbols`;
    return `<li class="streak"><span class="c">${bits2(l.total256)}</span><span class="w"><b>${esc(range)}: ${ctx.gloss(l.label)}</b>, ${num.format(l.count)} symbols, ${bits2(l.total256 / l.count)} bit each on average, ${bits2(l.total256)} bits in all ${l.first.cat !== b.cat || Math.abs(l.inByte256 - l.total256) > 0.5 ? `<span class="note">${[l.first.cat !== b.cat ? esc(catLabel(l.first.cat)) : "", Math.abs(l.inByte256 - l.total256) > 0.5 ? `${bits2(l.inByte256)} bits in this byte` : ""].filter(Boolean).join("; ")}</span>` : ""}</span></li>`;
  });
  return `<div class="bm-ph"><h3>Byte ${o}: <code>${hex2(ctx.card[o]!)}</code> <span class="mono note">${ctx.card[o]!.toString(2).padStart(8, "0")}</span></h3><button type="button" class="small" data-bm-close>Close</button></div>
<p>${esc(catLabel(b.cat))}${b.days ? `, ${esc(daysText(b.days))}` : ""}. The symbols whose bits fall in this byte, in coding order, with each one's cost in bits:</p>
<ol class="syms">${lines.join("")}</ol>`;
}

/* ---------------- interaction ---------------- */

const cell = (o: number) => document.querySelector<HTMLButtonElement>(`#bm-map .bm-b[data-o="${o}"]`);

function focusByte(o: number, scroll = true) {
  o = Math.max(0, Math.min(map.bytes.length - 1, o));
  cell(current)?.setAttribute("tabindex", "-1");
  current = o;
  const c = cell(o)!;
  c.setAttribute("tabindex", "0");
  c.focus({ preventScroll: !scroll });
  show(o);
}

function show(o: number) {
  document.getElementById("bm-read")!.innerHTML = `Byte ${o}: ${readout(o)}`;
}

function pin(o: number) {
  if (pinned >= 0) cell(pinned)?.removeAttribute("aria-pressed");
  pinned = o;
  cell(o)?.setAttribute("aria-pressed", "true");
  const p = document.getElementById("bm-panel")!;
  p.innerHTML = panel(o);
  p.hidden = false;
  highlight(map.bytes[o]!.cat, false);
  document.dispatchEvent(new CustomEvent("bytemap:select", { detail: { cat: map.bytes[o]!.cat } }));
}

function unpin() {
  if (pinned >= 0) cell(pinned)?.removeAttribute("aria-pressed");
  const was = pinned;
  pinned = -1;
  document.getElementById("bm-panel")!.hidden = true;
  if (was >= 0) cell(was)?.focus();
}

/** Mark one category's bytes (and its legend key); null clears. */
export function highlight(cat: string | null, scroll = true) {
  const m = document.getElementById("bm-map");
  if (!m) return;
  m.classList.toggle("hl", !!cat);
  for (const r of m.querySelectorAll<HTMLElement>(".bm-run")) r.classList.toggle("on", r.dataset.cat === cat);
  for (const k of document.querySelectorAll<HTMLElement>(".bm-key")) k.setAttribute("aria-pressed", String(k.dataset.cat === cat));
  if (cat && scroll) m.querySelector<HTMLElement>(`.bm-run[data-cat="${CSS.escape(cat)}"]`)?.scrollIntoView({ block: "nearest" });
}

export function bindByteMap(root: HTMLElement) {
  const m = root.querySelector<HTMLElement>("#bm-map");
  if (!m || m.dataset.bound) return;
  m.dataset.bound = "1";
  m.addEventListener("mouseover", (e) => { const c = (e.target as HTMLElement).closest<HTMLElement>(".bm-b"); if (c) show(+c.dataset.o!); });
  m.addEventListener("focusin", (e) => { const c = (e.target as HTMLElement).closest<HTMLElement>(".bm-b"); if (c) { current = +c.dataset.o!; show(current); } });
  m.addEventListener("click", (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>(".bm-b");
    if (!c) return;
    const o = +c.dataset.o!;
    if (pinned === o) { unpin(); return; }
    focusByte(o, false);
    pin(o);
  });
  m.addEventListener("keydown", (e) => {
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 16, ArrowUp: -16, PageDown: 128, PageUp: -128 };
    if (e.key in step) { e.preventDefault(); focusByte(current + step[e.key]!); }
    else if (e.key === "Home") { e.preventDefault(); focusByte(0); }
    else if (e.key === "End") { e.preventDefault(); focusByte(map.bytes.length - 1); }
    else if (e.key === "Escape") unpin();
  });
  const panelEl = root.querySelector<HTMLElement>("#bm-panel")!;
  panelEl.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest("[data-bm-close]")) unpin(); });
  panelEl.addEventListener("keydown", (e) => { if (e.key === "Escape") unpin(); });
  for (const k of root.querySelectorAll<HTMLElement>(".bm-key")) k.addEventListener("click", () => {
    const on = k.getAttribute("aria-pressed") === "true";
    highlight(on ? null : k.dataset.cat!);
    document.dispatchEvent(new CustomEvent("bytemap:select", { detail: { cat: on ? null : k.dataset.cat } }));
  });
  root.querySelector<HTMLSelectElement>("#bm-jump")?.addEventListener("change", (e) => {
    const r = map.runs[+(e.target as HTMLSelectElement).value]!;
    document.getElementById(`bm-run-${map.runs.indexOf(r)}`)?.scrollIntoView({ block: "start" });
    focusByte(r.from, false);
  });
}

/** For checks: the map as computed. */
export const currentMap = () => map;
