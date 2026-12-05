/**
 * The byte map: every byte of the card as a cell, grouped into runs of bytes the trace attributes to
 * the same category (site/shared/bytemap.ts). Hover or focus shows a one-line readout; a click, a tap,
 * Enter or Space pins a panel listing the symbols that overlap the byte. Arrow keys move between
 * bytes. Categories are told apart by their labels and by a pattern band on each cell, never by hue.
 */
import type { CycleSpan, Trace } from "../../site/shared/trace.ts";
import { categoryName, fmtBits } from "../../site/shared/trace.ts";
import { byteMap, HASH_CODEC_REF_BYTES, shareLines, type ByteMap } from "../../site/shared/bytemap.ts";
import { CHECK_BYTES } from "../../src/card.ts";

export type TraceWithPool = Trace & {
  poolBytes?: number;
  poolMode?: "none" | "raw" | "huffman" | "deflate" | string;
  poolRawBytes?: number;
  poolStrings?: string[];
};

const num = new Intl.NumberFormat("en-US");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const hex2 = (b: number) => b.toString(16).padStart(2, "0");
const bits2 = (cost256: number) => (cost256 / 256 < 1 ? (cost256 / 256).toFixed(2) : fmtBits(cost256));
const pctText = (part: number, total: number) => {
  if (total <= 0) return "0%";
  const p = (100 * part) / total;
  return p < 1 ? "<1%" : `${Math.round(p)}%`;
};
/** Number of band styles; categories take them in order of first appearance. */
const STYLES = 12;
const LABEL_MIN = 6; // a run this many bytes or wider carries its label inline

export interface ByteMapContext {
  card: Uint8Array;
  trace: TraceWithPool;
  spans: CycleSpan[];
  days: number;
  dateOf: (day: number) => string;
  gloss: (what: string) => string;
  codecSha256: string;
  codecRefBytes?: number;
}

let ctx: ByteMapContext;
let map: ByteMap;
let styleOf = new Map<string, number>();
let pinned = -1;
let current = 0;
let pinnedDay = -1;
let dayCosts: number[] = [];

const catLabel = (cat: string) => (
  cat === "reference" ? "Codec reference"
    : cat === "stringPool" ? "String pool"
    : cat === "check" ? "Check"
    : cat === "termination" ? "Range-coder termination"
    : categoryName(cat)
);
const poolModeLabel = (mode?: string) => (
  mode === "deflate" ? "Preset-dict DEFLATE"
    : mode === "huffman" ? "Static Huffman"
    : mode === "raw" ? "Raw UTF-8"
    : "Empty"
);
const daysText = (d: [number, number] | null) => (d ? (d[0] === d[1] ? `day ${d[0]} (${ctx.dateOf(d[0])})` : `days ${d[0]}–${d[1]}`) : "");
const cycleIndex = (day: number) => ctx.spans.find((c) => day >= c.from && day <= c.to)?.index ?? null;

function computeDayCosts(t: Trace, days: number): number[] {
  const costs = new Array<number>(Math.max(0, days)).fill(0);
  if (days <= 0) return costs;
  for (const s of t.symbols) {
    if (s.day < 0) continue;
    const len = Math.max(1, s.days ?? 1);
    const per = s.cost / 256 / len;
    const end = Math.min(days, s.day + len);
    for (let d = s.day; d < end; d++) costs[d]! += per;
  }
  return costs;
}

function poolSpotlightCard(t: TraceWithPool, totalCardBytes: number, refBytes: number): string {
  const pb = t.poolBytes ?? 0;
  if (pb <= 0) return "";
  const mode = t.poolMode ?? "none";
  const raw = t.poolRawBytes ?? 0;
  const strings = t.poolStrings ?? [];
  const poolStart = refBytes;
  const poolEnd = refBytes + pb - 1;
  const rangeLabel = pb === 1 ? `Byte ${poolStart}` : `Bytes ${poolStart}–${num.format(poolEnd)}`;
  const badge = poolModeLabel(mode);
  if (raw === 0 || strings.length === 0) {
    return `<div class="sp-card sp-card--empty" role="region" aria-label="String pool summary">
  <div class="sp-head">
    <div class="sp-title"><span class="sp-eyebrow">${rangeLabel}</span> <strong>String pool</strong> <span class="sp-badge">${esc(badge)}</span></div>
    <button type="button" class="small sp-hl" data-sp-hl>Highlight byte ${poolStart}</button>
  </div>
  <p class="sp-desc">This card carries no free-text names, custom URIs or display labels, so the leading string pool is a single <code>0x00</code> sentinel byte (${pctText(pb, totalCardBytes)} of the card). The range coder starts immediately at byte ${poolStart + 1}.</p>
</div>`;
  }
  const saved = raw - pb;
  const pctSaved = raw > 0 ? Math.round((100 * saved) / raw) : 0;
  const ratioW = Math.max(4, Math.min(100, Math.round((100 * pb) / Math.max(raw, pb))));
  const utf8 = new TextEncoder();
  const strItems = strings.map((s, idx) => {
    const b = utf8.encode(s).length;
    return `<li><span class="sp-idx">#${idx + 1}</span><code>${esc(s)}</code><span class="sp-len">${num.format(b)} B</span></li>`;
  }).join("");
  return `<div class="sp-card" role="region" aria-label="String pool spotlight">
  <div class="sp-head">
    <div class="sp-title"><span class="sp-eyebrow">${rangeLabel}</span> <strong>String pool</strong> <span class="sp-badge sp-badge--active">${esc(badge)}</span></div>
    <button type="button" class="small sp-hl" data-sp-hl>Highlight in byte map</button>
  </div>
  <div class="sp-metrics">
    <div class="sp-stat"><span class="sp-k">Raw UTF-8</span><span class="sp-v mono">${num.format(raw)} B</span></div>
    <div class="sp-arrow" aria-hidden="true">→</div>
    <div class="sp-stat"><span class="sp-k">On wire</span><span class="sp-v mono">${num.format(pb)} B</span></div>
    <div class="sp-stat"><span class="sp-k">Savings</span><span class="sp-v mono">${saved >= 0 ? `−${pctSaved}%` : `+${Math.abs(pctSaved)}%`}</span></div>
    <div class="sp-stat"><span class="sp-k">Strings</span><span class="sp-v mono">${num.format(strings.length)}</span></div>
  </div>
  <div class="sp-bar-wrap" aria-hidden="true">
    <div class="sp-bar-raw"><span class="sp-bar-comp" style="width:${ratioW}%"></span></div>
  </div>
  <p class="sp-desc">All distinct free-text values (names, source app, custom URIs, non-numeric codes, display labels and units) are packed once up front with <code>shc2-codec-kit::strpool</code> before the range coder starts at byte ${num.format(poolStart + pb)}.</p>
  <details class="sp-list-det"><summary>Inspect ${num.format(strings.length)} string${strings.length === 1 ? "" : "s"} in the pool (${num.format(raw)} B raw)</summary><ol class="sp-list">${strItems}</ol></details>
</div>`;
}

function daySparklineSection(days: number, spans: CycleSpan[]): string {
  if (days <= 1) return "";
  const W = 720;
  const H = 96;
  const PAD_T = 16;
  const PAD_B = 18;
  const plotH = H - PAD_T - PAD_B;
  const maxCost = Math.max(1, ...dayCosts);
  // Bin to at most 365 visual bars so very long spans remain crisp and lightweight
  const bins = Math.min(days, 365);
  const bars: string[] = [];
  const barW = W / bins;
  const meanCost = dayCosts.reduce((a, b) => a + b, 0) / days;
  const meanY = PAD_T + plotH - (meanCost / maxCost) * plotH;

  for (let b = 0; b < bins; b++) {
    const d0 = Math.floor((b * days) / bins);
    const d1 = Math.max(d0 + 1, Math.floor(((b + 1) * days) / bins));
    let peak = 0;
    let peakDay = d0;
    for (let d = d0; d < d1; d++) {
      const c = dayCosts[d] ?? 0;
      if (c >= peak) { peak = c; peakDay = d; }
    }
    const h = Math.max(1.5, (peak / maxCost) * plotH);
    const x = (b * barW).toFixed(2);
    const y = (PAD_T + plotH - h).toFixed(2);
    const w = Math.max(1, barW - (bins > 120 ? 0.35 : 1)).toFixed(2);
    const dense = peak >= meanCost * 1.5 ? " spark-bar--dense" : peak < 1 ? " spark-bar--quiet" : "";
    bars.push(`<rect class="spark-bar${dense}" x="${x}" y="${y}" width="${w}" height="${h.toFixed(2)}" data-day="${peakDay}" />`);
  }

  const onsetMarks = spans
    .filter((sp) => sp.index >= 1 && sp.from > 0 && sp.from < days)
    .map((sp) => {
      const x = ((sp.from / days) * W).toFixed(2);
      return `<line class="spark-onset" x1="${x}" y1="${PAD_T - 3}" x2="${x}" y2="${PAD_T + plotH}" /><text class="spark-ctick" x="${x}" y="10">C${sp.index}</text>`;
    })
    .join("");

  return `<div class="spark-card" role="region" aria-label="Per-day bit-cost sparkline">
  <div class="spark-head">
    <strong>Bits per day across ${num.format(days)} days</strong>
    <span class="note">mean ${meanCost.toFixed(1)} bits/day · peak ${maxCost.toFixed(1)} bits · hover or click a day to highlight its bytes below</span>
  </div>
  <div class="spark-svg-wrap">
    <svg class="spark-svg" id="bm-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Bar chart of bit cost per day across ${days} days, peak ${maxCost.toFixed(1)} bits" tabindex="0">
      <line class="spark-axis" x1="0" y1="${PAD_T + plotH}" x2="${W}" y2="${PAD_T + plotH}" />
      <line class="spark-mean" x1="0" y1="${meanY.toFixed(2)}" x2="${W}" y2="${meanY.toFixed(2)}" />
      ${onsetMarks}
      ${bars.join("")}
      <line class="spark-cursor" id="bm-spark-cur" x1="-10" y1="${PAD_T}" x2="-10" y2="${PAD_T + plotH}" />
    </svg>
    <div class="spark-axis-labels">
      <span>${esc(ctx.dateOf(0))} (day 0)</span>
      <span>${esc(ctx.dateOf(days - 1))} (day ${num.format(days - 1)})</span>
    </div>
  </div>
  <p class="spark-read" id="bm-spark-read" aria-live="polite">Hover or use arrow keys on the chart to trace any day's bit cost into the byte map below.</p>
</div>`;
}

function wireRegionBar(totalCardBytes: number, refBytes: number, poolBytes: number, rcBytes: number): string {
  const segs = [
    { key: "ref", cat: "reference", label: "Codec ref", bytes: refBytes },
    ...(poolBytes > 0 ? [{ key: "pool", cat: "stringPool", label: "String pool", bytes: poolBytes }] : []),
    { key: "rc", cat: "", label: "Range coder", bytes: rcBytes },
    { key: "chk", cat: "check", label: "Check", bytes: CHECK_BYTES },
  ];
  const bar = segs.map((s) => {
    const pct = Math.max(1.5, (100 * s.bytes) / Math.max(1, totalCardBytes));
    return `<span class="wr-seg wr-seg--${s.key}" style="flex:${pct.toFixed(2)} 1 0%" title="${esc(s.label)}: ${num.format(s.bytes)} B (${pctText(s.bytes, totalCardBytes)})"></span>`;
  }).join("");
  const labels = segs.map((s) =>
    `<span class="wr-item"><i class="wr-dot wr-seg--${s.key}" aria-hidden="true"></i>${esc(s.label)} <span class="mono">${num.format(s.bytes)} B</span></span>`,
  ).join("");
  return `<div class="wr-wrap" role="region" aria-label="Wire layout regions">
  <div class="wr-bar" aria-hidden="true">${bar}</div>
  <div class="wr-legend">${labels}</div>
</div>`;
}

export function byteMapSection(c: ByteMapContext): string {
  ctx = c;
  const refBytes = c.codecRefBytes ?? HASH_CODEC_REF_BYTES;
  const inputBytes = c.card.length - refBytes - CHECK_BYTES;
  map = byteMap(c.trace, inputBytes, CHECK_BYTES, refBytes);
  dayCosts = computeDayCosts(c.trace, c.days);
  pinned = -1;
  pinnedDay = -1;
  current = 0;
  styleOf = new Map();
  for (const r of map.runs) if (!styleOf.has(r.cat)) styleOf.set(r.cat, styleOf.size % STYLES);
  const counts = new Map<string, number>();
  for (const b of map.bytes) counts.set(b.cat, (counts.get(b.cat) ?? 0) + 1);
  const totalBytes = map.bytes.length;
  const poolBytes = map.poolBytes;
  const rcBytes = inputBytes - poolBytes;
  const poolMode = c.trace.poolMode ?? "none";

  const legend = [...styleOf.keys()].map((cat) => {
    const cnt = counts.get(cat)!;
    const regionClass = cat === "reference" ? " bm-key--ref" : cat === "stringPool" ? " bm-key--pool" : cat === "check" ? " bm-key--chk" : "";
    return `<li><button type="button" class="bm-key s${styleOf.get(cat)}${regionClass}" data-cat="${esc(cat)}" aria-pressed="false"><i aria-hidden="true"></i>${esc(catLabel(cat))} <span class="n">${num.format(cnt)} B · ${pctText(cnt, totalBytes)}</span></button></li>`;
  }).join("");

  const runs = map.runs.map((r, ri) => {
    const n = r.to - r.from + 1;
    const days = runDays(r.from, r.to);
    const extraLabel = r.cat === "stringPool" ? `, ${poolModeLabel(poolMode)}` : days ? `, ${daysText(days)}` : "";
    const label = `${catLabel(r.cat)}, byte${n > 1 ? `s ${r.from}–${r.to}` : ` ${r.from}`}${extraLabel}`;
    const regionMod = r.cat === "reference" ? " bm-run--ref" : r.cat === "stringPool" ? " bm-run--pool" : r.cat === "check" ? " bm-run--chk" : "";
    let prevCycle: number | null = null;
    const cells: string[] = [];
    for (let o = r.from; o <= r.to; o++) {
      const b = map.bytes[o]!;
      const cy = b.days ? cycleIndex(b.days[0]) : null;
      const newCycle = cy != null && prevCycle != null && cy !== prevCycle;
      if (cy != null) prevCycle = cy;
      cells.push(`<button type="button" class="bm-b${newCycle ? " cy" : ""}" data-o="${o}" tabindex="${o === 0 ? 0 : -1}" aria-label="Byte ${o}, ${hex2(ctx.card[o]!)}, ${esc(catLabel(b.cat))}">${hex2(ctx.card[o]!)}</button>`);
    }
    return `<div class="bm-run s${styleOf.get(r.cat)}${regionMod}${n >= LABEL_MIN ? " wide" : ""}" data-cat="${esc(r.cat)}" id="bm-run-${ri}" role="group" aria-label="${esc(label)}">${n >= LABEL_MIN ? `<span class="bm-rl">${esc(label)}</span>` : `<span class="bm-rl short" aria-hidden="true">${esc(catLabel(r.cat))}</span>`}<span class="bm-cells">${cells.join("")}</span></div>`;
  }).join("");

  const jump = map.bytes.length > 120
    ? `<label class="bm-jump">Jump to <select id="bm-jump">${map.runs.map((r, ri) => ({ r, ri })).filter(({ r }) => r.to - r.from + 1 >= LABEL_MIN || r.cat === "reference" || r.cat === "stringPool" || r.cat === "check").map(({ r, ri }) => `<option value="${ri}">${esc(catLabel(r.cat))}, ${r.from === r.to ? `byte ${r.from}` : `bytes ${r.from}–${r.to}`}</option>`).join("")}</select></label>` : "";

  const term = ctx.trace.terminationBits256;
  const rcSymCount = poolBytes > 0 ? Math.max(0, ctx.trace.symbols.length - 1) : ctx.trace.symbols.length;
  const rcSymbolBits256 = map.symbolBits256 - poolBytes * 2048;

  const poolStart = refBytes;
  const poolEnd = refBytes + poolBytes - 1;
  return `<h2>3. The card, byte by byte</h2>
<p>All ${num.format(ctx.card.length)} bytes of the card. Bytes 0–${refBytes - 1} (${refBytes} B) are the hash-addressed codec reference: byte 0 (<code>${hex2(ctx.card[0]!)}</code>) selects hash-addressing, followed by the 32-byte SHA-256 of <code>cycle-log.wasm</code> (<code>${esc(ctx.codecSha256.slice(0, 12))}…</code>). ${poolBytes > 0 ? (poolBytes === 1 ? `Byte ${poolStart}, <code>${hex2(ctx.card[poolStart]!)}</code>, is the empty string-pool sentinel. ` : `Bytes ${poolStart}–${num.format(poolEnd)} (${num.format(poolBytes)} B) are the leading compressed string pool (${esc(poolModeLabel(poolMode))}). `) : ""}The next ${num.format(rcBytes)} bytes are the adaptive range coder's stream (coding mode: “${esc(ctx.trace.mode)}”). The last ${CHECK_BYTES}, <code>${[...ctx.card.slice(-CHECK_BYTES)].map(hex2).join(" ")}</code>, are the check: the first ${CHECK_BYTES} bytes of the SHA-256 of everything before them.</p>
${wireRegionBar(ctx.card.length, refBytes, poolBytes, rcBytes)}
${poolSpotlightCard(c.trace, ctx.card.length, refBytes)}
${daySparklineSection(c.days, c.spans)}
<p class="note">String-pool bytes have exact boundaries. Inside the range coder, symbols share fractional bits: each of the ${num.format(rcSymCount)} range-coder symbols is placed at its cumulative cost (${fmtBits(rcSymbolBits256)} bits across ${num.format(rcBytes * 8)} bits; termination ${term <= 0 ? `saves ${fmtBits(-term)}` : `adds ${fmtBits(term)}`}, scale ${map.scale.toFixed(4)}), and each byte takes the category holding most of its 8 bits.</p>
<ul class="bm-legend" aria-label="Categories: select one to highlight its bytes">${legend}</ul>
<p class="note bm-help">Hover or move with the arrow keys for a summary of a byte; click, tap, Enter or Space to inspect what lives in it. A dashed left edge marks a byte where a new cycle begins.</p>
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
  if (b.cat === "reference") {
    const role = o === 0
      ? "hash-addressed codec tag (0x00 || SHA-256 of cycle-log.wasm)"
      : `hash-addressed codec reference (SHA-256 byte ${o} of 32 for cycle-log.wasm)`;
    return `<b>0x${hex2(v)}</b> = <span class="mono">${v.toString(2).padStart(8, "0")}</span>; ${esc(role)}`;
  }
  if (b.cat === "stringPool") {
    const mode = poolModeLabel(ctx.trace.poolMode);
    const pb = map.poolBytes;
    const posInPool = o - map.codecRefBytes;
    const role = posInPool === 0 ? (pb === 1 ? "empty string pool header (0x00)" : `string pool lead header byte (${mode}, ${num.format(pb)} B total)`) : `compressed string pool payload (${mode}, byte ${posInPool + 1} of ${pb})`;
    return `<b>0x${hex2(v)}</b> = <span class="mono">${v.toString(2).padStart(8, "0")}</span>; ${esc(role)}`;
  }
  if (b.cat === "check") {
    return `<b>0x${hex2(v)}</b> = <span class="mono">${v.toString(2).padStart(8, "0")}</span>; the check (SHA-256 of the bytes before it)`;
  }
  const where = catLabel(b.cat).toLowerCase() + (b.days ? `, ${daysText(b.days)}` : "");
  return `<b>0x${hex2(v)}</b> = <span class="mono">${v.toString(2).padStart(8, "0")}</span>; ${esc(where)}; ${num.format(b.shares.length)} symbol${b.shares.length === 1 ? "" : "s"}`;
}

function panel(o: number): string {
  const b = map.bytes[o]!;
  if (b.cat === "reference") {
    const role = o === 0
      ? `Byte 0 is the <code>0x00</code> hash-addressed tag (LEB128 0), signalling that a 32-byte module SHA-256 digest follows instead of a registered integer id.`
      : `Byte ${o} is byte ${o} of 32 of the SHA-256 digest of <code>cycle-log.wasm</code> (full digest: <code>${esc(ctx.codecSha256)}</code>).`;
    return `<div class="bm-ph"><h3>Byte ${o}: <code>${hex2(ctx.card[o]!)}</code> <span class="mono note">${ctx.card[o]!.toString(2).padStart(8, "0")}</span></h3><button type="button" class="small" data-bm-close>Close</button></div>
<p><strong>Bytes 0–${map.codecRefBytes - 1}: Hash-addressed codec reference (0x00 || SHA-256 of cycle-log.wasm).</strong> ${role} It names the exact module that reads the rest of the card and is not part of the range coder's output.</p>`;
  }
  if (b.cat === "stringPool") {
    const pb = map.poolBytes;
    const poolStart = map.codecRefBytes;
    const poolEnd = poolStart + pb - 1;
    const mode = ctx.trace.poolMode ?? "none";
    const modeName = poolModeLabel(mode);
    const raw = ctx.trace.poolRawBytes ?? 0;
    const strings = ctx.trace.poolStrings ?? [];
    const rangeStr = pb === 1 ? `Byte ${poolStart}` : `Bytes ${poolStart}–${num.format(poolEnd)}`;
    if (raw === 0) {
      return `<div class="bm-ph"><h3>Byte ${poolStart}: <code>${hex2(ctx.card[poolStart]!)}</code> <span class="mono note">${ctx.card[poolStart]!.toString(2).padStart(8, "0")}</span></h3><button type="button" class="small" data-bm-close>Close</button></div>
<p><strong>${rangeStr}: Empty string pool (1 B).</strong> No free-text names, custom URIs, display labels or units appear on this card, so the <code>shc2-codec-kit::strpool</code> header is a single <code>0x00</code> byte. The range coder starts immediately at byte ${poolStart + 1}.</p>`;
    }
    const hdr = ctx.card[poolStart]!;
    const modeBits = hdr >> 6;
    const low6 = hdr & 0x3f;
    const savedPct = raw > 0 ? Math.round((100 * (raw - pb)) / raw) : 0;
    const hdrExplain = o === poolStart
      ? `<p class="note">Lead byte <code>0x${hex2(hdr)}</code>: top 2 bits <code>${modeBits.toString(2).padStart(2, "0")}</code> select ${esc(modeName)}; low 6 bits <code>${low6}</code> ${low6 === 63 ? "signal a following ULEB128 length extension" : `give the ${low6}-byte pool body length directly`}.</p>`
      : "";
    const preview = strings.slice(0, 10).map((s) => `<code>${esc(s)}</code>`).join(" · ") + (strings.length > 10 ? ` <span class="note">… +${num.format(strings.length - 10)} more</span>` : "");
    return `<div class="bm-ph"><h3>Byte ${o}: <code>${hex2(ctx.card[o]!)}</code> <span class="mono note">${ctx.card[o]!.toString(2).padStart(8, "0")}</span></h3><button type="button" class="small" data-bm-close>Close</button></div>
<p><strong>${rangeStr}: Compressed string pool (${esc(modeName)}, ${num.format(pb)} B)</strong> holding ${num.format(strings.length)} distinct string${strings.length === 1 ? "" : "s"} (${num.format(raw)} B raw UTF-8, ${savedPct >= 0 ? `−${savedPct}%` : `+${Math.abs(savedPct)}%`}) referenced in walk order by the range coder starting at byte ${num.format(poolStart + pb)}.</p>
${hdrExplain}
<p class="sp-preview">${preview}</p>`;
  }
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

function bytesForDay(d: number): number[] {
  const out: number[] = [];
  for (const b of map.bytes) {
    if (b.days && d >= b.days[0] && d <= b.days[1]) out.push(b.offset);
  }
  return out;
}

function highlightDay(d: number, pinIt = false) {
  const m = document.getElementById("bm-map");
  const curLine = document.getElementById("bm-spark-cur");
  const read = document.getElementById("bm-spark-read");
  if (!m) return;
  for (const el of m.querySelectorAll<HTMLElement>(".bm-b.day-hl")) el.classList.remove("day-hl");
  if (d < 0 || d >= ctx.days) {
    if (curLine) curLine.setAttribute("x1", "-10"), curLine.setAttribute("x2", "-10");
    if (read) read.textContent = "Hover or use arrow keys on the chart to trace any day's bit cost into the byte map below.";
    return;
  }
  const offs = bytesForDay(d);
  for (const o of offs) cell(o)?.classList.add("day-hl");
  const x = (((d + 0.5) / ctx.days) * 720).toFixed(2);
  if (curLine) curLine.setAttribute("x1", x), curLine.setAttribute("x2", x);
  const cost = dayCosts[d] ?? 0;
  const byteDesc = offs.length === 0 ? "spread inside quiet-run symbols"
    : offs.length === 1 ? `byte ${offs[0]}`
    : `bytes ${offs[0]}–${offs[offs.length - 1]} (${offs.length} bytes)`;
  if (read) {
    read.innerHTML = `<b>Day ${d} (${esc(ctx.dateOf(d))})</b>: <b>${cost.toFixed(1)} bits</b> · ${esc(byteDesc)} <button type="button" class="small" data-day="${d}">Inspect day ${d}</button>${pinIt && offs.length ? ` <span class="note">(pinned in byte map)</span>` : ""}`;
  }
  if (pinIt && offs.length > 0) {
    highlight(null, false);
    const first = offs[0]!;
    cell(first)?.scrollIntoView({ block: "nearest" });
    pin(first);
  }
}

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
  root.querySelector<HTMLElement>("[data-sp-hl]")?.addEventListener("click", () => {
    highlight("stringPool", true);
    if (map.poolBytes > 0) pin(map.codecRefBytes);
  });
  root.querySelector<HTMLSelectElement>("#bm-jump")?.addEventListener("change", (e) => {
    const r = map.runs[+(e.target as HTMLSelectElement).value]!;
    document.getElementById(`bm-run-${map.runs.indexOf(r)}`)?.scrollIntoView({ block: "start" });
    focusByte(r.from, false);
  });
  const spark = root.querySelector<SVGSVGElement>("#bm-spark");
  if (spark && ctx.days > 1) {
    const dayFromClientX = (clientX: number) => {
      const rect = spark.getBoundingClientRect();
      const frac = Math.max(0, Math.min(0.999999, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.floor(frac * ctx.days);
    };
    spark.addEventListener("pointermove", (e) => highlightDay(dayFromClientX(e.clientX), false));
    spark.addEventListener("pointerleave", () => highlightDay(pinnedDay, false));
    spark.addEventListener("click", (e) => {
      const d = dayFromClientX(e.clientX);
      pinnedDay = pinnedDay === d ? -1 : d;
      highlightDay(pinnedDay, pinnedDay >= 0);
    });
    spark.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const next = pinnedDay < 0 ? 0 : Math.max(0, Math.min(ctx.days - 1, pinnedDay + (e.key === "ArrowRight" ? 1 : -1)));
        pinnedDay = next;
        highlightDay(pinnedDay, false);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (pinnedDay >= 0) highlightDay(pinnedDay, true);
      } else if (e.key === "Escape") {
        pinnedDay = -1;
        highlightDay(-1, false);
      }
    });
  }
}

/** For checks: the map as computed. */
export const currentMap = () => map;
