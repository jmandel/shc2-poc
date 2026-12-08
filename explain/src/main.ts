/**
 * How a card is packed: one real card taken apart. The page encodes the chosen persona with the
 * real codec (shc_encode), decodes it back (shc_decode), and asks the tools module for the trace
 * (cy_trace): every coded symbol in order, what it meant, and its cost in 1/256 bit. Every number on
 * the page is computed here from those three calls.
 *
 *   #p=<persona>&day=<n>
 */
import { addDays, ccToKey, datedSpan, datePart, isTextOnlyKey, perDaySeries, textFromKey, timePart, type CodeableConcept, type CycleLog } from "../../codecs/cycle-log/model-lib.ts";
import { CHECK_BYTES, pack, parse } from "../../src/card.ts";
import { bytesToDigits, SCHEME, VIEWER } from "../../src/transport.ts";
import { readingText, type ReadingPart } from "../../web/core/viewer/transform.ts";
import { unitLabel } from "../../web/core/viewer/vocab.ts";
import { qrToSvg } from "../../src/qr.ts";
import { decodeInput, traceInput } from "../../site/shared/codec.ts";
import { capacity, qrFor } from "../../site/shared/qrfit.ts";
import {
  categoryName, categoryRows, cycleRows, cycleSpans, fmtBits, fmtBytes, glossary, learningCurve, moments, parseTrace, reconcile, symbolsForDay,
  type CycleSpan, type Trace, type TraceSymbol,
} from "../../site/shared/trace.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { bindByteMap, byteMapSection, highlight, type TraceWithPool } from "./bytemap-view.ts";
import { PAGE_NAMES, TERMS } from "../../site/shared/terms.ts";
import { CODEC_SHA256, CODEC_SHA256_HEX, encodeCard, esc, loadModules, missingFeatures, num, unwrapDecodedBundleText, type Modules } from "../../site/shared/runtime.ts";
import { PERSONA_LIST, personaModel } from "../../site/shared/personas.ts";
import { HASH_CODEC_REF_BYTES } from "../../site/shared/bytemap.ts";

const app = document.getElementById("app")!;
const utf8 = new TextEncoder();
const DEFAULT_PERSONA = "copper-iud";

interface Card {
  persona: string;
  model: CycleLog;
  span: { start: string; end: string; days: number } | null;
  modelJsonBytes: number;
  input: Uint8Array;
  card: Uint8Array;
  digits: string;
  trace: TraceWithPool;
  bundleBytes: number;
  bundleText: string;
  entries: number;
  encodeMs: number;
  decodeMs: number;
  spans: CycleSpan[];
  gloss: Map<string, string>;
}

let mods: Modules;
let cur: Card;
let generation = 0;

function readHash() {
  const q = new URLSearchParams(location.hash.replace(/^#/, ""));
  const p = q.get("p");
  return { persona: PERSONA_LIST.some((x) => x.name === p) ? p! : DEFAULT_PERSONA, day: q.has("day") ? Number(q.get("day")) : null };
}

async function makeCard(persona: string): Promise<Card> {
  const model = await personaModel(persona);
  const json = JSON.stringify(model);
  const enc = await encodeCard(mods.codec, model);
  if (enc.status !== 0) throw new Error(`The encoder refused ${persona} (${enc.statusName}): ${enc.text}`);
  const dec = await decodeInput(mods.codec, enc.bytes);
  if (dec.status !== 0) throw new Error(`The codec could not decode its own card (${dec.statusName}): ${dec.text}`);
  const tr = await traceInput(mods.tools, enc.bytes);
  if (tr.status !== 0) throw new Error(`The trace failed (${tr.statusName}): ${tr.text}`);
  const card = pack({ codec: { sha256: CODEC_SHA256 }, input: enc.bytes });
  const bundleText = unwrapDecodedBundleText(dec.text);
  return {
    persona, model, span: datedSpan(model), modelJsonBytes: utf8.encode(json).length, input: enc.bytes, card, digits: bytesToDigits(card), trace: parseTrace(tr.text),
    bundleBytes: utf8.encode(bundleText).length, bundleText, entries: (JSON.parse(bundleText).entry as unknown[]).length, encodeMs: enc.ms, decodeMs: dec.ms,
    spans: cycleSpans(model), gloss: glossary(model),
  };
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

const hex2 = (b: number) => b.toString(16).padStart(2, "0");
const dateOf = (d: number) => (cur.span ? addDays(cur.span.start, d) : "");

/** Trace text with names for known concepts: "SNOMED CT 431416001" becomes "… (Menstrual cramp)". */
function gloss(what: string): string {
  let out = esc(what);
  out = out.replace(/(?:SNOMED CT|LOINC|RxNorm) ([\dA-Z]+(?:-\d)?)/g, (m, id) => (cur.gloss.has(id) ? `${m} <span class="gl">(${esc(cur.gloss.get(id)!)})</span>` : m));
  return out;
}

function symRow(s: TraceSymbol, running?: number): string {
  const run = running != null ? ` <span class="run">${fmtBits(running)} so far</span>` : "";
  return `<li><span class="c">${fmtBits(s.cost)}</span><span class="w">${gloss(s.what)}${run}</span></li>`;
}

function symList(syms: TraceSymbol[], withRunning: boolean): string {
  let running = 0;
  return `<ol class="syms">${syms.map((s) => { running += s.cost; return symRow(s, withRunning ? running : undefined); }).join("")}</ol>`;
}

function bars(rows: { label: string; cost: number; extra?: string; attrs?: string }[], unit: "bits" | "bytes"): string {
  const max = Math.max(1, ...rows.map((r) => r.cost));
  return `<ol class="bars">${rows.map((r) => `<li${r.attrs ?? ""}><div class="bar-h"><span>${r.label}</span><span class="v">${unit === "bytes" ? `${fmtBytes(r.cost)} B` : `${fmtBits(r.cost)} bits`}${r.extra ?? ""}</span></div><div class="bar-t" aria-hidden="true"><span style="width:${((100 * r.cost) / max).toFixed(2)}%"></span></div></li>`).join("")}</ol>`;
}

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

function secPipeline(): string {
  const qr = qrFor(cur.card, "bare");
  const totalChars = SCHEME.length + cur.digits.length;
  const poolBytes = cur.trace.poolBytes ?? 0;
  const rcBytes = Math.max(0, cur.input.length - poolBytes);
  const multBundle = cur.card.length > 0 ? Math.round(cur.bundleBytes / cur.card.length) : 0;
  const multModel = cur.modelJsonBytes > 0 ? (cur.bundleBytes / cur.modelJsonBytes).toFixed(1) : "1.0";
  const modelPct = Math.max(2, Math.min(100, (100 * cur.modelJsonBytes) / Math.max(1, cur.bundleBytes)));
  const cardPct = Math.max(1.5, Math.min(100, (100 * cur.card.length) / Math.max(1, cur.bundleBytes)));
  const poolW = Math.max(3, Math.round((100 * poolBytes) / Math.max(1, cur.card.length)));
  const rcW = Math.max(3, Math.round((100 * rcBytes) / Math.max(1, cur.card.length)));
  const arrowSvg = `<span class="pipe-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg></span>`;
  return `<div class="pipe-strip" role="region" aria-label="Compression pipeline summary">
  <div class="pipe-stage">
    <span class="pipe-step">Stage 1</span>
    <strong class="pipe-name">FHIR Bundle JSON</strong>
    <div class="pipe-val mono">${num.format(cur.bundleBytes)} B</div>
    <div class="pipe-sub">${num.format(cur.entries)} resources</div>
    <div class="pipe-bar" aria-hidden="true"><span style="width:100%"></span></div>
  </div>
  ${arrowSvg}
  <div class="pipe-stage">
    <span class="pipe-step">Stage 2</span>
    <strong class="pipe-name">${TERMS.inputModel}</strong>
    <div class="pipe-val mono">${num.format(cur.modelJsonBytes)} B</div>
    <div class="pipe-sub">${multModel}× smaller than FHIR</div>
    <div class="pipe-bar" aria-hidden="true"><span style="width:${modelPct.toFixed(1)}%"></span></div>
  </div>
  ${arrowSvg}
  <div class="pipe-stage pipe-stage--accent">
    <span class="pipe-step">Stage 3</span>
    <strong class="pipe-name">String pool + Range coder</strong>
    <div class="pipe-val mono">${num.format(cur.card.length)} B</div>
    <div class="pipe-sub"><b>${num.format(multBundle)}× smaller</b> · ${num.format(poolBytes)} B pool + ${num.format(rcBytes)} B coded</div>
    <div class="pipe-bar pipe-bar--split" aria-hidden="true"><span class="p-pool" style="width:${poolW}%"></span><span class="p-rc" style="width:${rcW}%"></span></div>
  </div>
  ${arrowSvg}
  <div class="pipe-stage">
    <span class="pipe-step">Stage 4</span>
    <strong class="pipe-name">QR digits</strong>
    <div class="pipe-val mono">${num.format(totalChars)} chars</div>
    <div class="pipe-sub">${qr ? `Version ${qr.version}-L (${qr.size}×${qr.size} modules)` : "Over Version 40-L"}</div>
    <div class="pipe-bar" aria-hidden="true"><span style="width:${cardPct.toFixed(1)}%"></span></div>
  </div>
</div>`;
}

function secQr(): string {
  const qr = qrFor(cur.card, "bare");
  const qrHtml = qr ? `<div class="qr small" role="img" aria-label="QR code, Version ${qr.version}">${qrToSvg(qr, { border: 4 })}</div>` : "";
  return `<h2>1. The text in the QR code</h2>
<p class="mono qrtext"><span class="scheme">${SCHEME}</span>${cur.digits}</p>
<p>${num.format(SCHEME.length + cur.digits.length)} characters: the ${SCHEME.length}-character scheme <code>${SCHEME}</code> and ${num.format(cur.digits.length)} decimal digits. A QR code stores digits in numeric mode, 3 digits in 10 bits, and every scanner hands digits back unchanged.${qr ? ` This text is a Version ${qr.version} QR code (${qr.size} modules a side) at error correction L.` : ""}</p>
${qrHtml}
<p class="note">The form meant for phone cameras puts a link to the viewer in front, <code>${esc(VIEWER)}</code>, so a camera opens the viewer with the card after the <code>#</code>, which browsers never send to a server.</p>`;
}

function secDigits(): string {
  const nBlocks = Math.ceil(cur.card.length / 7);
  const show = [0, 1, 2].filter((i) => i < nBlocks);
  if (nBlocks > 3) show.push(nBlocks - 1);
  let at = 0;
  const rows: string[] = [];
  for (let i = 0; i < nBlocks; i++) {
    const bytes = cur.card.subarray(i * 7, i * 7 + 7);
    const len = bytes.length === 7 ? 17 : bytesToDigits(bytes).length;
    const digits = cur.digits.slice(at, at + len);
    at += len;
    if (!show.includes(i)) continue;
    if (i === nBlocks - 1 && nBlocks > 4) rows.push(`<tr><td colspan="3" class="note">… ${num.format(nBlocks - 4)} more blocks …</td></tr>`);
    rows.push(`<tr><td class="n">${i + 1}</td><td class="mono">${digits}</td><td class="mono">${[...bytes].map(hex2).join(" ")}</td></tr>`);
  }
  const full = Math.floor(cur.card.length / 7), tail = cur.card.length % 7;
  return `<h2>2. Digits to bytes</h2>
<p>Every 17 digits are one decimal number below 10<sup>17</sup>, which is just above 2<sup>56</sup>, so they hold exactly 7 bytes. The arithmetic fits in 64-bit integers and leading zero bytes survive. A shorter last group carries the remaining 1–6 bytes.</p>
<p>Here: ${num.format(full)} groups of 17 digits${tail ? ` and a last group of ${cur.digits.length - full * 17} digits for ${tail} byte${tail > 1 ? "s" : ""}` : ""}, ${num.format(cur.card.length)} bytes in all.</p>
<div class="tablewrap"><table class="blocks"><thead><tr><th class="n">#</th><th>Digits</th><th>Bytes (hex)</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function secBytes(): string {
  return byteMapSection({ card: cur.card, trace: cur.trace, spans: cur.spans, days: cur.span?.days ?? 0, dateOf, gloss, codecSha256: CODEC_SHA256_HEX, codecRefBytes: HASH_CODEC_REF_BYTES });
}

const SERIES_LABELS: [keyof CycleLog, string][] = [
  ["bleeding", TERMS.bleeding], ["volume", "Measured volume (mL)"], ["pain", "Pain"], ["mucus", "Cervical mucus"], ["ovulationTest", TERMS.ovulationTest], ["progesteroneTest", TERMS.progesteroneTest],
  ["pregnancyTest", TERMS.pregnancyTest], ["sex", "Sexual activity"], ["mood", "Mood"], ["energy", "Energy"], ["sleep", "Sleep"], ["pill", "Pill log"],
];

function secInput(): string {
  const m = cur.model;
  const counts: string[] = [];
  // every per-day series: entries and days (a day can hold several entries, with times of day)
  const LABEL = new Map<string, string>([...SERIES_LABELS.map(([k, l]) => [k as string, l] as [string, string]), ["symptoms", "Symptoms"], ["bbt", "Basal temperature"], ["skinTemp", "Skin temperature"], ["medications", "Medications"]]);
  for (const s of perDaySeries(m)) {
    if (!LABEL.has(s.name)) continue;
    if (!s.entries.length) continue;
    const days = new Set(s.entries.map((e) => datePart(e.date))).size;
    const n = s.entries.length, timed = s.entries.filter((e) => timePart(e.date) != null).length;
    counts.push(`${LABEL.get(s.name)}: ${n > days ? `${num.format(n)} entries on ${num.format(days)} days` : `${num.format(days)} days`}${timed ? `, ${timed === n ? "all" : num.format(timed)} with a time of day` : ""}`);
  }
  if ((m.intervals ?? []).length) counts.push(`${TERMS.intervals}: ${m.intervals!.length} intervals`);
  if ((m.procedures ?? []).length) counts.push(`${TERMS.procedures}: ${m.procedures!.length}`);
  if ((m.custom ?? []).length) counts.push(`Custom series: ${m.custom!.length}`);
  if ((m.conditions ?? []).length) counts.push(`Reported conditions: ${m.conditions!.length}`);
  if ((m.answers ?? []).length) counts.push(`Screening answers: ${m.answers!.length}`);
  if (m.source) counts.push(`${TERMS.source}: ${m.source.name}`);
  if (m.exportedAt) counts.push(`Exported at: ${m.exportedAt}`);
  if (m.patient) counts.push("Identity: name and/or birth date");
  const spanDesc = cur.span ? `covering ${num.format(cur.span.days)} days from ${cur.span.start} to ${cur.span.end}` : "with no dated entries";
  return `<h2>4. What the codec input says</h2>
<p>Developers never build the bytes by hand. They fill in a small input model, one value per day per series, and call the codec's encoder. For this record the model is ${num.format(cur.modelJsonBytes)} bytes of JSON ${spanDesc}:</p>
<ul class="dense">${counts.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
<p>The encoder turned it into ${num.format(cur.input.length)} bytes in ${cur.encodeMs.toFixed(1)} ms. The decoder turned those bytes back into a FHIR Bundle of ${num.format(cur.entries)} entries and ${num.format(cur.bundleBytes)} bytes of JSON in ${cur.decodeMs.toFixed(1)} ms, ${num.format(Math.round(cur.bundleBytes / cur.card.length))} times the size of the card.</p>
${fhirJsonActions("fhir-json", cur.entries, cur.bundleBytes)}
<p>The decoder is a WebAssembly module of ${num.format(mods.codecBytes)} bytes with ${mods.codecImports} imports. With nothing imported it cannot reach the network, the clock, storage or the page: it can only compute, and the page gives it bytes and takes a Bundle back.</p>
<details><summary>The model as JSON (${num.format(cur.modelJsonBytes)} bytes)</summary><pre class="json" data-lazy="json"></pre></details>`;
}

function secBits(): string {
  const t = cur.trace;
  const rec = reconcile(t, cur.input.length, HASH_CODEC_REF_BYTES);
  const rows = categoryRows(t);
  const catBlock = (r: (typeof rows)[number]) => {
    const n = r.symbols;
    return `<details class="cat" data-cat="${r.cat}"><summary><div class="bar-h"><span>${esc(r.name)}</span><span class="v">${fmtBytes(r.cost)} B · ${num.format(n)} symbol${n > 1 ? "s" : ""}</span></div><div class="bar-t" aria-hidden="true"><span style="width:${((100 * r.cost) / rows[0]!.cost).toFixed(2)}%"></span></div></summary><div data-lazy="cat"></div></details>`;
  };
  const small = rows.filter((r) => r.cost < 2048);
  const cats = rows.filter((r) => r.cost >= 2048).map(catBlock).join("") + (small.length
    ? `<details class="cat small"><summary><div class="bar-h"><span>${small.length} categories under 1 byte each: ${esc(small.map((r) => r.name.toLowerCase()).join(", "))}</span><span class="v">${fmtBytes(small.reduce((a, r) => a + r.cost, 0))} B</span></div></summary>${small.map(catBlock).join("")}</details>`
    : "");
  const term = rec.terminationBits256;
  const ok = rec.ok
    ? `<p id="reconcile">The sum: the ${num.format(t.symbols.length)} symbols cost ${fmtBits(rec.symbolBits256)} bits; the per-category totals sum to the same. The range coder's termination ${term <= 0 ? `saves ${fmtBits(-term)}` : `adds ${fmtBits(term)}`} bits, giving ${num.format(rec.inputBytes * 8)} bits = ${num.format(rec.inputBytes)} bytes of input; + ${HASH_CODEC_REF_BYTES}-byte hash-addressed codec reference + ${rec.checkBytes}-byte check = <b>${num.format(rec.cardBytes)} bytes</b>, the card above.</p>`
    : `<p class="error" id="reconcile">The trace does not add up: ${esc(rec.problems.join("; "))}</p>`;
  const learn = bestLearning();
  return `<h2>5. Where the bits go</h2>
<p>The codec input starts with a byte-aligned string pool (carrying distinct names, custom URIs, display labels and units) followed by one stream from an adaptive range coder. Every range-coder decision gets a probability from a model of what usually comes next, and costs −log<sub>2</sub> of that probability: a decision the model expected at 99% costs 0.01 bits, one it gave 1% costs 6.6 bits. The trace below is the codec's own record of all ${num.format(t.symbols.length)} entries (runs of unrecorded days are merged into one), with their cost in bits.</p>
${ok}
<p>Open a category for its symbols, grouped by cycle, with running totals.</p>
<div id="cats">${cats}</div>
${learn ? `<p><b>The coder learns this person's pattern as it goes.</b> Nothing about this person is in the codec in advance: probabilities start even and follow the counts of what has been seen, in contexts such as the day of the period, yesterday's value and how far away the next period is. ${learn}</p>` : ""}`;
}

/** A sentence comparing early and late costs in the category with the most recorded facts (non-numeric). */
function bestLearning(): string {
  const candidates = ["bleeding", "symptoms", "pill", "mood", "energy", "mucus", "sex", "pain", "ovulationTest"];
  let best: { cat: string; c: NonNullable<ReturnType<typeof learningCurve>> } | null = null;
  for (const cat of candidates) {
    const c = learningCurve(cur.trace, cat);
    if (c && (!best || c.n > best.c.n)) best = { cat, c };
  }
  if (!best) return "";
  const { cat, c } = best;
  return `In ${esc(categoryName(cat).toLowerCase())}, ${num.format(c.n)} recorded days: the first third cost ${fmtBits(c.firstThird)} bits a day on average, the last third ${fmtBits(c.lastThird)}.`;
}

function catDetail(cat: string): string {
  const syms = cur.trace.symbols.filter((s) => s.cat === cat);
  const groups = new Map<string, TraceSymbol[]>();
  for (const s of syms) {
    const span = s.day < 0 ? null : cur.spans.find((c) => s.day >= c.from && s.day <= c.to);
    const key = span ? `${span.label}, days ${span.from}–${span.to}` : "whole card";
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(s);
  }
  let running = 0;
  const out: string[] = [];
  for (const [key, list] of groups) {
    const sub = list.reduce((a, s) => a + s.cost, 0);
    out.push(`<h4>${esc(key)}: ${fmtBits(sub)} bits</h4><ol class="syms">${list.map((s) => { running += s.cost; return symRow(s, running); }).join("")}</ol>`);
  }
  return out.join("");
}

function secCycles(): string {
  const { rows, wholeCard, wholeCardSymbols } = cycleRows(cur.trace, cur.spans);
  const len = (c: CycleSpan) => c.to - c.from + 1;
  const bars0 = bars(rows.map((r) => ({
    label: `${esc(r.span.label)} <span class="note">${dateOf(r.span.from)}, ${len(r.span)} days${r.span.complete ? "" : " (open)"}</span>`,
    cost: r.cost,
    extra: ` <span class="note">${(r.cost / 256 / len(r.span)).toFixed(1)}/day</span>`,
  })), "bits");
  const lengths = cur.trace.symbols.filter((s) => /^cycle \d+ length|first period starts|no further period onset/.test(s.what));
  const complete = rows.filter((r) => r.span.complete && r.span.index >= 1);
  let compare = "";
  if (complete.length >= 4) {
    const perDay = (r: (typeof rows)[number]) => r.cost / 256 / len(r.span);
    const later = complete.slice(2).map(perDay).sort((a, b) => a - b);
    compare = `<p>The first complete cycle cost ${perDay(complete[0]!).toFixed(1)} bits a day; from the third complete cycle on, the median is ${later[later.length >> 1]!.toFixed(1)} bits a day.</p>`;
  }
  return `<h2>6. Cycle by cycle</h2>
<p>Bits spent on each cycle's days, all categories together. A cycle runs from one period onset to the day before the next; ${num.format(wholeCardSymbols)} symbols that describe the whole card (window, identity, contraception, pregnancy and breastfeeding, period onsets and cycle lengths, series headers, declarations) are not in any cycle and cost ${fmtBits(wholeCard)} bits.</p>
${bars0}
${compare}
<h3>Predicting each period from the previous cycles</h3>
<p>Period onsets are coded first, before any day. The first cycle length is a plain number. After that the coder predicts the next length as the median of the last three and codes only the difference, so a regular cycle costs a bit or two and a surprise costs more. Bleeding on each period day is then predicted from yesterday and from the same day of the previous period.</p>
${lengths.length ? symList(lengths, false) : "<p>No period onset is recorded, so nothing is predicted.</p>"}`;
}

function secMoments(): string {
  const ms = moments(cur.trace);
  if (!ms.length) return "";
  return `<h2>7. Moments worth a look</h2>
<p>Picked from this card's trace automatically.</p>
<ul class="moments">${ms.map((m) => `<li><b>${esc(m.title)}:</b> ${gloss(m.symbol.what)} — <b>${fmtBits(m.symbol.cost)} bits</b> <span class="note">(${esc(m.note)})</span>${m.symbol.day >= 0 ? ` <button type="button" class="small" data-day="${m.symbol.day}">Show day ${m.symbol.day}</button>` : ""}</li>`).join("")}</ul>`;
}

function dayFacts(d: number): [string, string][] {
  const m = cur.model;
  const date = dateOf(d);
  const out: [string, string][] = [];
  const nameKey = (k: string) => {
    if (isTextOnlyKey(k)) return textFromKey(k)!;
    return cur.gloss.get(k) ?? cur.gloss.get(k.slice(k.indexOf("|") + 1)) ?? k;
  };
  const name = (c: string | CodeableConcept): string => {
    if (typeof c === "string") return nameKey(c);
    if (c.text) return c.text;
    if ("coding" in c && c.coding?.[0]) return c.coding[0].display ?? nameKey(ccToKey(c));
    return nameKey(ccToKey(c));
  };
  const onDay = <T extends { date: string }>(arr: T[] | undefined) => (arr ?? []).filter((e) => datePart(e.date) === date);
  const fmtAt = (dt: string) => { const t = timePart(dt); return t ? ` at ${t}` : ""; };
  // a day of a series: its entries, each with its time of day as the card holds it (local time and offset)
  const entries = <T extends { date: string; value: any }>(arr: T[] | undefined, f: (v: any) => string) =>
    onDay(arr).map((e) => `${f(e.value)}${fmtAt(e.date)}`).join("; ");
  const tempEntries = (arr: { date: string; value: number; excluded?: boolean; excludeReason?: string | CodeableConcept }[] | undefined, unit: string) =>
    onDay(arr).map((e) => `${e.value.toFixed(2)} ${unit === "Cel" ? "°C" : "°F"}${fmtAt(e.date)}${e.excluded ? ` (excluded${e.excludeReason ? `: ${name(e.excludeReason)}` : ""})` : ""}`).join("; ");
  for (const [k, label] of SERIES_LABELS) {
    const v = entries(m[k] as { date: string; value: any }[] | undefined, (x) => (k === "sleep" ? `${x} min` : typeof x === "object" && x !== null ? name(x) : String(x)));
    if (v) out.push([label, v]);
  }
  const sym = entries(m.symptoms, name);
  if (sym) out.push(["Symptoms", sym]);
  if (m.bbt?.entries) { const v = tempEntries(m.bbt.entries, m.bbt.unit); if (v) out.push(["Basal temperature", v]); }
  if (m.skinTemp?.entries) { const v = tempEntries(m.skinTemp.entries, m.skinTemp.unit); if (v) out.push([m.skinTemp.kind === "deviation" ? "Skin temperature, from baseline" : "Skin temperature", v]); }
  for (const x of onDay(m.answers)) out.push([`Answer: ${x.question}`, typeof x.value === "object" && x.value !== null ? name(x.value) : String(x.value)]);
  const meds = onDay(m.medications).map((e) => `${name(e.code)}${e.dose ? ` ${e.dose.value} ${unitLabel(e.dose.unit)}`.trimEnd() : ""} (${e.status})${fmtAt(e.date)}`).join("; ");
  if (meds) out.push(["Medications", meds]);
  for (const iv of m.intervals ?? []) if (date >= iv.start && date <= iv.end) out.push([TERMS.intervals, `${"kind" in iv ? iv.kind : `${name(iv.code)}: ${name(iv.value)}`}, ${iv.start}–${iv.end}`]);
  for (const p of onDay(m.procedures)) out.push(["Procedure", name(p.code)]);
  for (const c of m.custom ?? []) {
    if (c.valueType === "components") {
      const compDef = new Map(c.components.map((k) => [ccToKey(k.code), k]));
      const val = onDay(c.entries).map((e) => {
        const parts: ReadingPart[] = e.components.map((cv) => {
          const k = compDef.get(ccToKey(cv.code));
          const key = ccToKey(cv.code);
          const text = k?.valueType === "quantity" ? `${cv.value} ${unitLabel(k.unit)}`.trim()
            : typeof cv.value === "object" && cv.value !== null ? name(cv.value) : String(cv.value);
          return { key, label: name(cv.code), text, num: k?.valueType === "quantity" ? (cv.value as number) : undefined, unit: k?.valueType === "quantity" ? k.unit : undefined };
        });
        return `${readingText(parts)}${fmtAt(e.date)}`;
      }).join("; ");
      if (val) out.push([`Custom: ${name(c.code)}`, val]);
    } else {
      const val = entries(c.entries as { date: string; value: any }[], (v) =>
        c.valueType === "coded" ? name(v) : c.valueType === "quantity" ? `${v} ${unitLabel(c.unit)}`.trim() : String(v),
      );
      if (val) out.push([`Custom: ${name(c.code)}`, val]);
    }
  }
  // times of day of answers and procedures (a series' entries carry theirs above)
  const times: string[] = [];
  for (const x of onDay(m.answers)) { const t = timePart(x.date); if (t) times.push(`answer ${x.question} ${t}`); }
  for (const p of onDay(m.procedures)) { const t = timePart(p.date); if (t) times.push(`procedure ${name(p.code)} ${t}`); }
  if (times.length) out.push(["Times of day", times.join(", ")]);
  return out;
}

function dayView(d: number): string {
  const facts = dayFacts(d);
  const syms = symbolsForDay(cur.trace, d);
  const own = syms.filter((x) => !x.run).reduce((a, x) => a + x.s.cost, 0);
  const runs = syms.filter((x) => x.run);
  const span = cur.spans.find((c) => d >= c.from && d <= c.to);
  return `<p><b>Day ${d}, ${dateOf(d)}</b>${span ? ` <span class="note">(${esc(span.label)}${span.index >= 1 ? `, day ${d - span.from + 1}` : ""})</span>` : ""}</p>
<div class="day2"><div><h3>Recorded</h3>${facts.length ? `<dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "<p>Nothing recorded on this day.</p>"}</div>
<div><h3>Bits that carry it: ${fmtBits(own)}</h3>${symList(syms.filter((x) => !x.run).map((x) => x.s), false)}
${runs.length ? `<p class="note">Also covered by ${runs.length} run${runs.length > 1 ? "s" : ""} of unrecorded days, each coded once for the whole run:</p>${symList(runs.map((x) => x.s), false)}` : ""}${blocksFor(d)}</div></div>`;
}
/**
 * A day's further entries and its times of day are not coded with the day: the codec codes, per series, how many
 * further entries there are and on which days, then the times of day series by series, each as one block for the
 * whole card. The blocks this day draws on, from the trace.
 */
function blocksFor(d: number): string {
  const date = dateOf(d);
  const multi: string[] = [], timed: string[] = [];
  const isSet = (name: string) => name === "symptoms" || name === "medications" || (cur.model.custom ?? []).some((c) => ccToKey(c.code) === name && c.valueType === "coded");
  for (const s of perDaySeries(cur.model)) {
    const es = s.entries.filter((e) => datePart(e.date) === date);
    if (es.length > 1 && !(isSet(s.name) && es.every((e) => timePart(e.date) == null))) multi.push(s.name);
    if (es.some((e) => timePart(e.date) != null)) timed.push(s.name);
  }
  if ((cur.model.answers ?? []).some((x) => datePart(x.date) === date && timePart(x.date) != null)) timed.push("answers");
  if ((cur.model.procedures ?? []).some((p) => datePart(p.date) === date && timePart(p.date) != null)) timed.push("procedures");
  if (!multi.length && !timed.length) return "";
  const block = (re: (n: string) => RegExp, names: string[]) => cur.trace.symbols.filter((x) => x.day < 0 && names.some((n) => re(n).test(x.what)));
  const esc2 = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // the trace names a custom series "custom <system name> <code>" or text-only custom series
  const pat = (n: string) => (isTextOnlyKey(n) ? `custom [^:]*${esc2(textFromKey(n)!)}` : n.includes("|") ? `custom [^:]*\\b${esc2(n.slice(n.indexOf("|") + 1))}` : esc2(n));
  const further = block((n) => new RegExp(`^${pat(n)}: \\d+ further entr`), multi);
  const times = block((n) => new RegExp(`^${pat(n)} times of day:`), timed);
  const head = cur.trace.symbols.filter((x) => x.day < 0 && x.cat === "times" && /^times of day and days with several entries/.test(x.what));
  const label = (n: string) => (isTextOnlyKey(n) ? textFromKey(n)! : n.includes("|") ? cur.gloss.get(n) ?? cur.gloss.get(n.slice(n.indexOf("|") + 1)) ?? n : categoryName(n)).toLowerCase();
  return `<p class="note">${multi.length ? `This day holds more than one entry of ${esc(multi.map(label).join(", "))}. ` : ""}${timed.length ? "Its entries carry times of day. " : ""}Further entries and times of day are coded in blocks for the whole card, series by series, not with the day; the blocks this day draws on:</p>${symList([...head, ...further, ...times], false)}`;
}

function secDay(day: number): string {
  return `<h2 id="day-h">8. One day</h2>
<p>A day's facts next to the symbols that carried them.</p>
<div class="daynav"><button type="button" id="prev" aria-label="Previous day">◀ Previous</button>
<label>Day <input id="daynum" type="number" min="0" max="${Math.max(0, (cur.span?.days ?? 1) - 1)}" value="${day}" inputmode="numeric"></label>
<button type="button" id="next" aria-label="Next day">Next ▶</button></div>
<div id="dayview" aria-live="polite">${dayView(day)}</div>`;
}

function secNumbers(): string {
  const numeric = ["bbt", "skinTemp", "volume", "sleep"].filter((c) => (cur.trace.categories[c] ?? 0) > 2048);
  const rows = numeric.map((cat) => {
    const facts = cur.trace.symbols.filter((s) => s.cat === cat && s.day >= 0 && !s.days && !/not recorded/.test(s.what));
    const total = facts.reduce((a, s) => a + s.cost, 0);
    return `<li>${esc(categoryName(cat))}: ${num.format(facts.length)} values, ${fmtBytes(total)} bytes, ${(total / 256 / facts.length).toFixed(1)} bits per value on average.</li>`;
  });
  const custom = (cur.model.custom ?? []).filter((c) => c.valueType === "quantity" || (c.valueType === "components" && c.components.some((k) => k.valueType === "quantity"))).length;
  return `<h2>9. Daily numbers</h2>
<p>Temperature, sleep and other daily measurements are where most of a heavy tracker's bytes go. Each value is coded as its difference from a prediction (yesterday's value, a running level, the level for this part of the cycle, or for this weekday, whichever has been closest lately), on the coarsest grid all the values share. The prediction removes the trend, but not the day-to-day noise: a thermometer that reads to 0.01 °C with noise of several hundredths needs a few bits for every reading, however good the model.</p>
${rows.length ? `<ul class="dense">${rows.join("")}</ul>` : `<p>This card has no basal temperature or sleep series${custom ? "; its custom quantity series are coded the same way, in the custom category" : ""}. The power-tracker ${TERMS.sample} has both.</p>`}`;
}

/** The bedrock case: bleeding days only, from a calendar. */
let quick: string | null = null;
async function quickExample(): Promise<string> {
  if (quick != null) return quick;
  if (!PERSONA_LIST.some((p) => p.name === "calendar-only")) return (quick = "");
  const c = cur.persona === "calendar-only" ? cur : await makeCard("calendar-only");
  const bleedDays = new Set((c.model.bleeding ?? []).map((e) => datePart(e.date))).size;
  quick = `The smallest useful record: <a href="#p=calendar-only" data-persona="calendar-only">calendar-only</a>, ${num.format(bleedDays)} bleeding days from a calendar, is a card of ${num.format(c.card.length)} bytes.`;
  return quick;
}

let ownVocabDecl: string | null = null;
async function declarationSummary(): Promise<string> {
  if (ownVocabDecl != null) return ownVocabDecl;
  const other = cur.persona === "own-vocabulary" ? cur : await makeCard("own-vocabulary");
  const d = other.trace.symbols.filter((s) => s.cat === "declarations");
  const cost = d.reduce((a, s) => a + s.cost, 0);
  ownVocabDecl = `The own-vocabulary ${TERMS.sample} declares ${num.format(d.length)} concepts and code systems for ${fmtBytes(cost)} bytes, ${Math.round((100 * cost) / 2048 / other.card.length)}% of its ${num.format(other.card.length)}-byte card.`;
  return ownVocabDecl;
}

function secDeclarations(): string {
  const d = cur.trace.symbols.filter((s) => s.cat === "declarations");
  const cost = d.reduce((a, s) => a + s.cost, 0);
  return `<h2>10. What leaving the built-ins costs</h2>
<p>The codec has short codes for the concepts a cycle tracker usually needs: 35 symptoms, 7 medications, the levels of each series, contraception kinds. Anything else is still allowed (any code from any code system, with a display label for an app's own codes), but the first use spells it out: the code system, the code and the label, as text. Later uses refer back to it cheaply.</p>
<p>${d.length ? `This card declares ${num.format(d.length)} concept${d.length > 1 ? "s" : ""} for ${fmtBits(cost)} bits (${fmtBytes(cost)} bytes).` : "This card declares nothing."} <span id="ownvocab"></span></p>
${d.length ? `<details><summary>The declarations</summary>${symList(d, true)}</details>` : ""}`;
}

const PAGE = 250;
function secAll(): string {
  return `<h2>11. Every symbol, in coding order</h2>
<details id="all"><summary>All ${num.format(cur.trace.symbols.length)} symbols with running totals</summary><ol class="syms" id="all-list"></ol><p><button type="button" id="more">Show ${PAGE} more</button></p></details>`;
}
function appendAll(): void {
  const list = document.getElementById("all-list")!;
  const from = list.querySelectorAll("li:not(.sep)").length;
  let running = cur.trace.symbols.slice(0, from).reduce((a, s) => a + s.cost, 0);
  const html: string[] = [];
  let prevCat = from > 0 ? cur.trace.symbols[from - 1]!.cat : "";
  for (const s of cur.trace.symbols.slice(from, from + PAGE)) {
    running += s.cost;
    if (s.cat !== prevCat) html.push(`<li class="sep">${esc(categoryName(s.cat))}</li>`);
    prevCat = s.cat;
    html.push(`<li><span class="c">${fmtBits(s.cost)}</span><span class="w">${gloss(s.what)} <span class="run">${fmtBytes(running)} B so far</span></span></li>`);
  }
  list.insertAdjacentHTML("beforeend", html.join(""));
  const more = document.getElementById("more")!;
  more.hidden = from + PAGE >= cur.trace.symbols.length;
}

function secLimits(): string {
  return `<h2>12. Limits</h2>
<ul class="dense">
<li><b>Days and entries.</b> Facts belong to calendar days. A day can hold several entries of a series, each with an optional time of day and its UTC offset; repeated entries are each carried. Sub-daily streams from a wearable do not fit.</li>
<li><b>No ceiling on work.</b> The format sets no budget for time, memory or output. A decode always finishes, because every loop is bounded by a limit of the model itself (days, series, facts). The only refusal for size is a card over 4,096 bytes, which is more than any QR code holds. The worst cards that can be constructed take about half a second to decode on a desktop; real records take milliseconds.</li>
<li><b>Size.</b> A card is at most what a Version 40 QR code holds: ${num.format(capacity(40, "bare"))} bytes with the bare scheme, ${num.format(capacity(40, "viewer"))} with the viewer link. Free text, per-reading device or exclusion flags, predictions and the order of an app's own ordinal levels are not carried.</li>
</ul>
<p>The field-by-field audit against what Apple Health, Clue, Flo, Natural Cycles, Fitbit, Samsung and drip store, with everything that does not fit and why: <a href="../expressiveness/">What the model can and cannot carry</a>. The wire format: <a href="../format/">Wire format</a>.</p>`;
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

function header(): string {
  const opts = PERSONA_LIST.map((p) => `<option value="${p.name}"${p.name === cur?.persona ? " selected" : ""}>${esc(p.name)}</option>`).join("");
  return `<div class="pagehead"><h1>${PAGE_NAMES.explain}</h1>
<p class="lede">One real card taken apart, from the text in the QR code down to the bits of each day.</p>
<p>Every number on this page is computed in this page from the card and from the codec's own trace of it.</p>
<p class="persona-pick"><label>Sample record <select id="persona">${opts}</select></label> <span class="note" id="ptitle"></span></p>
<p class="note" id="quick"></p>
<nav class="contents" aria-labelledby="contents-h" id="contents" hidden></nav></div>`;
}

/** The contents list: one link per section, from the sections' own headings. */
function contents(): void {
  const nav = document.getElementById("contents")!;
  const items = [...document.querySelectorAll<HTMLElement>("#body > section")].map((s, i) => {
    const h = s.querySelector("h2")!;
    s.id = `sec-${i + 1}`;
    h.tabIndex = -1;
    return `<li><a href="#${s.id}">${esc(h.textContent!.replace(/^\d+\.\s*/, ""))}</a></li>`;
  });
  const wasOpen = nav.querySelector("details")?.open ?? !matchMedia("(max-width: 47.99rem)").matches;
  nav.innerHTML = `<details${wasOpen ? " open" : ""}><summary id="contents-h">Contents</summary><ol>${items.join("")}</ol></details>`;
  nav.hidden = false;
}

async function show(persona: string, day: number | null) {
  const gen = ++generation;
  const card = await makeCard(persona);
  if (gen !== generation) return;
  cur = card;
  const firstOnset = cur.spans.find((c) => c.index >= 1)?.from ?? 0;
  const maxDays = cur.span?.days ?? 0;
  const d = day != null && day >= 0 && day < maxDays ? day : firstOnset;
  (document.getElementById("persona") as HTMLSelectElement).value = persona;
  document.getElementById("ptitle")!.textContent = PERSONA_LIST.find((p) => p.name === persona)?.title ?? "";
  document.getElementById("body")!.innerHTML = secPipeline() + [secQr(), secDigits(), secBytes(), secInput(), secBits(), secCycles(), secMoments(), secDay(d), secNumbers(), secDeclarations(), secAll(), secLimits()]
    .filter(Boolean).map((s) => `<section>${s}</section>`).join("");
  contents();
  setHash(d);
  bindFhirJson(document.getElementById("body")!, "fhir-json", cur.bundleText, `cycle-log-${persona}.fhir.json`);
  bindByteMap(document.getElementById("body")!);
  // Shown on this card: what the codec alone makes of its input without the last byte, and what the
  // card check makes of the card cut by one byte and by three (the check and one input byte).
  decodeInput(mods.codec, cur.input.slice(0, -1)).then((r) => {
    if (gen !== generation) return;
    const el = document.getElementById("bm-prefix");
    if (!el) return;
    const items: string[] = [];
    const rBundle = r.status === 0 ? unwrapDecodedBundleText(r.text) : "";
    items.push(r.status === 0
      ? `The codec alone, given this card's input without its last byte (${num.format(cur.input.length - 1)} bytes), decodes it without complaint ${rBundle === cur.bundleText ? "to the same Bundle" : `to a different Bundle: ${num.format((JSON.parse(rBundle).entry as unknown[]).length)} entries and ${num.format(utf8.encode(rBundle).length)} bytes, against ${num.format(cur.entries)} entries and ${num.format(cur.bundleBytes)} bytes`}.`
      : `The codec alone, given this card's input without its last byte (${num.format(cur.input.length - 1)} bytes), refuses it (${r.statusName}); not every input is a prefix of another.`);
    for (const cut of [1, 1 + CHECK_BYTES]) {
      let outcome: string;
      try { parse(cur.card.slice(0, -cut)); outcome = "accepted: the check matched by chance"; }
      catch (e) { outcome = `refused before any codec runs: “${(e as Error).message}”`; }
      items.push(`The card without its last ${cut === 1 ? "byte" : `${cut} bytes (the check and one input byte)`}, ${num.format(cur.card.length - cut)} bytes: ${outcome}.`);
    }
    el.innerHTML = items.map((t) => `<li>${esc(t)}</li>`).join("");
  });
  document.body.dataset.ready = String(gen);
  declarationSummary().then((s) => { if (gen === generation) document.getElementById("ownvocab")!.textContent = s; });
  quickExample().then((html) => { if (gen === generation) document.getElementById("quick")!.innerHTML = html; });
}

function setHash(day: number) {
  history.replaceState(null, "", `#p=${encodeURIComponent(cur.persona)}&day=${day}`);
}

function showDay(d: number, scroll = false) {
  d = Math.max(0, Math.min(Math.max(0, (cur.span?.days ?? 1) - 1), Math.round(d)));
  (document.getElementById("daynum") as HTMLInputElement).value = String(d);
  document.getElementById("dayview")!.innerHTML = dayView(d);
  setHash(d);
  if (scroll) document.getElementById("day-h")!.scrollIntoView();
}

async function boot() {
  const missing = missingFeatures();
  if (missing) { app.innerHTML = `<div class="pagehead"><h1>${PAGE_NAMES.explain}</h1></div><p class="error" role="alert">${esc(missing)}</p>`; return; }
  const h = readHash();
  app.innerHTML = header() + `<div id="body"><p>Loading the codec…</p></div>`;
  (document.getElementById("persona") as HTMLSelectElement).value = h.persona;
  mods = await loadModules();
  await show(h.persona, h.day);
  app.addEventListener("change", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.id === "persona") void show((t as HTMLSelectElement).value, null);
    if (t.id === "daynum") showDay(Number((t as HTMLInputElement).value));
  });
  app.addEventListener("click", (ev) => {
    const link = (ev.target as HTMLElement).closest<HTMLElement>("a[data-persona]");
    if (link) { ev.preventDefault(); void show(link.dataset.persona!, null); return; }
    // contents links jump within the page; the address keeps the record and day
    const jump = (ev.target as HTMLElement).closest<HTMLAnchorElement>("#contents a");
    if (jump) {
      ev.preventDefault();
      const sec = document.getElementById(jump.getAttribute("href")!.slice(1));
      sec?.scrollIntoView();
      sec?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
      return;
    }
    const t = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!t) return;
    if (t.dataset.day) showDay(Number(t.dataset.day), true);
    else if (t.id === "prev" || t.id === "next") showDay(Number((document.getElementById("daynum") as HTMLInputElement).value) + (t.id === "next" ? 1 : -1));
    else if (t.id === "more") appendAll();
  });
  // A byte or a legend key selected in the byte map marks its category in the breakdown.
  document.addEventListener("bytemap:select", (ev) => {
    const cat = (ev as CustomEvent<{ cat: string | null }>).detail.cat;
    for (const d of app.querySelectorAll<HTMLElement>("details.cat[data-cat]")) d.classList.toggle("sel", d.dataset.cat === cat);
  });
  app.addEventListener("toggle", (ev) => {
    const det = ev.target as HTMLDetailsElement;
    if (!det.open) return;
    const lazy = det.querySelector<HTMLElement>(":scope > [data-lazy]");
    if (lazy && !lazy.dataset.done) {
      lazy.dataset.done = "1";
      if (lazy.dataset.lazy === "cat") lazy.innerHTML = catDetail(det.dataset.cat!);
      if (lazy.dataset.lazy === "json") lazy.textContent = JSON.stringify(cur.model);
    }
    if (det.id === "all" && !document.getElementById("all-list")!.children.length) appendAll();
    if (det.classList.contains("cat") && det.dataset.cat && det.open) highlight(det.dataset.cat, false);
  }, true);
}

boot().catch((e) => {
  console.error(e);
  app.insertAdjacentHTML("beforeend", `<p class="error" role="alert">This page could not start: ${esc((e as Error).message)}</p>`);
});

