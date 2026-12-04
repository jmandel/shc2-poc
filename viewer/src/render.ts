/**
 * render.ts — the page, as plain DOM (HTML strings + SVG drawn at the measured
 * pixel width). Sections appear only when the Bundle has data for them.
 */
import { TERMS } from "../../site/shared/terms.ts";
import { addDays, fmtDate, fmtRange, fmtShort, median, MONTHS } from "./dates.ts";
import { fmtPartial, PARAMS, pauseWord, risesAcross, type Analysis, type Cycle, type Episode } from "./derive.ts";
import { CRITERIA, SOURCES } from "./figo.ts";
import { recordEndDate, type DayRec, type Interval, type OtherSeries, type ViewModel } from "./transform.ts";
import { numericParts, partStats, partsText, readingsText } from "./vitals.ts";
import { BP_SYSTOLIC, ENERGY_NAMES, MOOD_NAMES, MUCUS_ORDER, TEST_NAMES, unitLabel } from "./vocab.ts";

export const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
/** "recorded", or on a reduced card "on this card": absence on a reduced card is never "not recorded". */
const recWord = (vm: ViewModel) => (vm.reduced ? "on this card" : "recorded");
/** A sentence for section notes on a reduced card. */
const reducedLine = (vm: ViewModel) => (vm.reduced ? " The record was reduced to fit: what follows is what the card holds, which may be coarser or less than was logged." : "");

/** How a pasted Bundle became the record shown: the lifter's counts, by resource. */
/** `exact`: nothing lost (resources carried as written or written differently); `spelling`: how many were written differently, listed in `spellingHtml`. */
export interface PastedInfo { exact: boolean; resources: number; carried: number; changed: number; excluded: number; spelling?: number; spellingHtml?: string }
/** What the page knows about where the Bundle came from. */
export interface RenderCtx {
  origin?: "sample" | "card" | "pasted";
  /** for a pasted Bundle: what the lifter carried (the record shown is the codec's Bundle for the lifted model) */
  pasted?: PastedInfo;
  /** the page shows the record as a QR code (the jump list gets an entry for it) */
  hasCard?: boolean;
  /** compressed card bytes, raw FHIR JSON bytes, and QR version when available */
  cardBytes?: number;
  bundleBytes?: number;
  qrVersion?: number | null;
}
const unitText = (u: string | undefined) => unitLabel(u);
const hm = (min: number) => `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, "0")}`;

/** A chart drawn once its container's width is known (and again on resize). */
export interface Chart { id: string; draw: (width: number, fontPx: number) => string }

/** Wrap text into SVG lines no wider than maxW (approximate glyph width 0.58 em). Returns markup and height used. */
export function svgText(text: string, x: number, y: number, fs: number, maxW: number, attrs = ""): { svg: string; h: number } {
  const per = Math.max(4, Math.floor(maxW / (fs * 0.58)));
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/)) {
    while (word.length > per) { if (line) { lines.push(line); line = ""; } lines.push(word.slice(0, per)); word = word.slice(per); }
    if (!line) line = word;
    else if ((line + " " + word).length <= per) line += " " + word;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  const lh = fs * 1.2;
  const svg = lines.map((l, i) => `<text x="${x}" y="${y + fs + i * lh}" font-size="${fs}" ${attrs}>${esc(l)}</text>`).join("");
  return { svg, h: lines.length * lh };
}

/** Month tick labels for a time axis of n days at px per day: 3 letters if there is room, else initials, else every third month. */
function monthTicks(vm: ViewModel, px: number, fs: number, y0: number, y1: number, labelY: number, w: number): string {
  const month = 30.4 * px;
  // a three-letter name needs about 1.9 em and a gap after it; an initial about 0.7 em
  const style = month >= fs * 2.6 ? 3 : month >= fs * 1.1 ? 1 : 0;
  const out: string[] = [];
  vm.days.forEach((d, i) => {
    if (d.date.slice(8) !== "01" && i !== 0) return;
    const x = i * px;
    if (d.date.slice(8) === "01") out.push(`<line x1="${x}" x2="${x}" y1="${y0}" y2="${y1}" stroke="#d5dae0" stroke-width="1"/>`);
    const mo = +d.date.slice(5, 7);
    const name = MONTHS[mo - 1];
    const lab = style === 3 ? name : style === 1 ? name[0] : mo % 3 === 1 ? name : "";
    if (!lab || x + 2 + fs * 0.75 * lab.length > w) return;
    if (i === 0 && d.date.slice(8) !== "01" && (30 - +d.date.slice(8)) * px < fs * 0.6 * lab.length) return; // partial first month too narrow
    out.push(`<text x="${x + 2}" y="${labelY}" font-size="${fs}" fill="${MUTED}">${lab}</text>`);
  });
  return out.join("");
}

/* ---------- shared cell classes ---------- */

export function bleedClass(d: DayRec): string {
  if (d.bleeding === true) return d.flow != null && d.flow > 0 ? `f${d.flow}` : "fb";
  if (d.bleeding === false) return "f0";
  return "nr";
}
/** The flow ramp, as style.css --f1..--f4: one hue, evenly spaced in lightness (L* about 87, 64, 43, 10; heavy is the darkest by a wide step, so it stays apart from moderate in greyscale), so it reads in greyscale. */
const FLOW_FILL = ["#ffffff", "#f1d3cc", "#d4877a", "#a8463a", "#33100b"];
const INK = "#1d2733";
/**
 * The bleeding states in SVG, drawn as the "Bleeding by day" grid draws them (style.css .c.f0 … .c.nr):
 * flow levels filled dark to light, bleeding without an amount hatched in the moderate colour,
 * recorded "no" white with a grey border, nothing recorded grey hatching.
 * `sfx` keeps pattern ids unique to one chart.
 */
function bleedDefs(sfx: string): string {
  return `<pattern id="bl-fb-${sfx}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#fff"/><rect width="3" height="5" fill="${FLOW_FILL[3]}"/></pattern>` +
    `<pattern id="bl-nr-${sfx}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#f7f8f9"/><rect width="1.5" height="4" fill="#c3cad2"/></pattern>`;
}
function bleedRect(cls: string, x: number, y: number, w: number, h: number, sfx: string, extra = ""): string {
  const st: Record<string, [string, string | null]> = {
    f4: [FLOW_FILL[4], null], f3: [FLOW_FILL[3], null], f2: [FLOW_FILL[2], null], f1: [FLOW_FILL[1], FLOW_FILL[3]],
    fb: [`url(#bl-fb-${sfx})`, null], f0: ["#fff", "#9ea8b3"], nr: [`url(#bl-nr-${sfx})`, null],
  };
  const [fill, stroke] = st[cls] ?? st.nr;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1"` : ""}${extra}/>`;
}
/** A cell's state in words, for screen readers and the day panel's announcement. */
export function bleedWords(d: DayRec, reduced = false): string {
  if (d.bleeding === true) return d.flow != null && d.flow > 0 ? `bleeding, ${FLOW_WORDS[d.flow]}` : "bleeding, amount not given";
  if (d.bleeding === false) return "no bleeding, recorded";
  return reduced ? "bleeding not on this card" : "bleeding not recorded"; // about bleeding only: other facts of the day may be there
}
const FLOW_WORDS = ["no flow", "spotting", "light flow", "moderate flow", "heavy flow"];
const MUTED = "#5b6673";
const LINE = "#2c4a6e";

/* ---------- page ---------- */

export function renderRecord(vm: ViewModel, a: Analysis, sourceLabel: string, ctx: RenderCtx = {}): { html: string; charts: Chart[] } {
  const charts: Chart[] = [];
  const parts: string[] = [];
  parts.push(header(vm, a, sourceLabel, ctx));
  parts.push(summary(vm, a));
  parts.push(answersSection(vm, a));
  parts.push(overviewSection(vm, a, charts));
  if (a.cycles.some((c) => c.length != null)) parts.push(cyclesSection(vm, a));
  parts.push(volumeSection(vm, a));
  parts.push(fertilitySection(vm, a, charts));
  parts.push(symptomSection(vm, a));
  parts.push(wellbeingSection(vm, a, charts));
  parts.push(sexSection(vm, a, charts));
  parts.push(testsSection(vm));
  parts.push(medsSection(vm, a, charts));
  parts.push(vitalsSection(vm, a, charts));
  parts.push(otherSection(vm, a, charts));
  parts.push(recordedSection(vm, a));
  // the jump list: only the sections this record has, under the header
  const links = parts.slice(1).flatMap((p) => [...p.matchAll(/<section id="([^"]+)"><h2>([^<]+)<\/h2>/g)].map((m) => [m[1], m[2]] as const));
  if (ctx.hasCard) links.push(["card", "QR code"]);
  const jump = `<nav class="jump" aria-label="Sections of this record"><ul>${links.map(([id, t]) => `<li><a href="#${id}" data-jump="${id}">${esc(t)}</a></li>`).join("")}</ul></nav>`;
  parts.splice(1, 0, jump);
  return { html: parts.filter(Boolean).join("\n"), charts };
}

/** "1994-02-09" -> "Feb 9, 1994"; "1988-11" -> "Nov 1988"; "1990" -> "1990". */
export function fmtBirth(b: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(b)) return fmtDate(b.slice(0, 10));
  if (/^\d{4}-\d{2}$/.test(b)) return `${MONTHS[+b.slice(5, 7) - 1]} ${b.slice(0, 4)}`;
  return b;
}
/** Age on `on` (YYYY-MM-DD), or null when the birth date's precision leaves it uncertain. */
export function ageOn(b: string, on: string): number | null {
  const y = +on.slice(0, 4) - +b.slice(0, 4);
  if (/^\d{4}-\d{2}-\d{2}$/.test(b)) return on.slice(5) >= b.slice(5, 10) ? y : y - 1;
  if (/^\d{4}-\d{2}$/.test(b)) {
    const bm = b.slice(5, 7), om = on.slice(5, 7);
    if (om === bm) return null; // birthday month: could be either side
    return om > bm ? y : y - 1;
  }
  return null; // year only
}

const numFmt = new Intl.NumberFormat("en-US");

function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  return `${numFmt.format(n)} B`;
}

/** Upfront quantitative overview: FHIR resource count, logged-day coverage bar, cycle/series count, QR size, and a proportional data-composition bar. */
function snapshotBlock(vm: ViewModel, a: Analysis, ctx: RenderCtx): string {
  const loggedDays = vm.days.filter((d) => d.n > 0).length;
  const dayPct = vm.window.days > 0 ? Math.round((100 * loggedDays) / vm.window.days) : 0;

  // Count entries by clinical category for the proportional composition bar
  const countKeys = (keys: string[]) => {
    let total = 0;
    for (const d of vm.days) for (const k of keys) total += d.entries[k]?.length ?? 0;
    return total;
  };
  const customEntries = vm.otherSeries.reduce((s, o) => s + o.values.length, 0) + vm.otherEntries.length;
  const contextEntries = vm.conditions.length + vm.intervals.length + vm.procedures.length + vm.surgicalHistory.length + vm.answers.length;
  const cats: { label: string; count: number; color: string }[] = [
    { label: TERMS.bleeding, count: countKeys(["bleeding", "volume"]), color: "#a8463a" },
    { label: "Pain & symptoms", count: countKeys(["pain", "symptoms"]), color: "#d97706" },
    { label: "Temperature & fertility", count: countKeys(["bbt", "skinTemp", "mucus", "ovTest", "pdgTest", "pregTest"]), color: "#0d9488" },
    { label: "Wellbeing & sex", count: countKeys(["mood", "energy", "sleep", "sex"]), color: "#2563eb" },
    { label: "Medications & pill", count: countKeys(["meds", "pill"]), color: "#7c3aed" },
    { label: "Vitals & custom", count: customEntries, color: "#0284c7" },
    { label: "Context & answers", count: contextEntries, color: "#64748b" },
  ].filter((c) => c.count > 0);
  const totalDataEntries = cats.reduce((s, c) => s + c.count, 0);

  // FHIR resource type breakdown
  const rc = vm.resourceCounts ?? {};
  const rcParts: string[] = [];
  if (rc.Observation) rcParts.push(`${numFmt.format(rc.Observation)} Obs`);
  if (rc.MedicationStatement) rcParts.push(`${numFmt.format(rc.MedicationStatement)} Med`);
  if (rc.Procedure) rcParts.push(`${numFmt.format(rc.Procedure)} Proc`);
  if (rc.Condition) rcParts.push(`${numFmt.format(rc.Condition)} Cond`);
  const rcDetail = rcParts.length ? rcParts.join(" · ") : "FHIR R4 Bundle";

  // Cycles / periods KPI when bleeding is present, else active categories
  const counted = a.cycles.filter((c) => c.length != null && c.used);
  const lens = counted.map((c) => c.length!);
  const medLen = lens.length ? Math.round(median(lens)) : null;
  const bleedDays = a.episodes.reduce((s, e) => s + e.bleedDays, 0);
  const cycleTile = a.episodes.length > 0
    ? `<div class="kpi">
  <span class="kpi-label">${a.allWithdrawal ? "Withdrawal bleeds" : "Periods"}</span>
  <strong class="kpi-val">${numFmt.format(a.episodes.length)}</strong>
  <span class="kpi-sub">${medLen != null ? `median ${medLen}d · range ${Math.min(...lens)}–${Math.max(...lens)}d` : `${plural(bleedDays, "bleeding day")}`}</span>
</div>`
    : `<div class="kpi">
  <span class="kpi-label">Data categories</span>
  <strong class="kpi-val">${cats.length}</strong>
  <span class="kpi-sub">${numFmt.format(totalDataEntries)} recorded facts</span>
</div>`;

  // QR compression tile when card/bundle sizes are known
  const qrTile = ctx.cardBytes && ctx.bundleBytes
    ? `<div class="kpi kpi-accent">
  <span class="kpi-label">QR card size</span>
  <strong class="kpi-val">${numFmt.format(ctx.cardBytes)} B</strong>
  <span class="kpi-sub">${ctx.qrVersion ? `Version ${ctx.qrVersion} · ` : ""}${numFmt.format(Math.max(1, Math.round(ctx.bundleBytes / ctx.cardBytes)))}&times; smaller than ${fmtBytesShort(ctx.bundleBytes)} FHIR</span>
</div>`
    : "";

  // Proportional composition bar
  const bar = totalDataEntries > 0
    ? `<div class="comp-wrap" aria-label="Recorded data entries by category">
  <div class="comp-head"><span>Data mix</span><span class="comp-tot">${numFmt.format(totalDataEntries)} ${totalDataEntries === 1 ? "entry" : "entries"} across ${plural(cats.length, "category", "categories")}</span></div>
  <div class="comp-bar" role="img" aria-label="${esc(cats.map((c) => `${c.label}: ${c.count}`).join(", "))}">
    ${cats.map((c) => `<span class="comp-seg" style="flex-grow:${c.count};background:${c.color}" title="${esc(c.label)}: ${numFmt.format(c.count)} (${Math.round((100 * c.count) / totalDataEntries)}%)"></span>`).join("")}
  </div>
  <ul class="comp-legend">${cats.map((c) => `<li><i style="background:${c.color}"></i>${esc(c.label)} <b>${numFmt.format(c.count)}</b></li>`).join("")}</ul>
</div>`
    : "";

  return `<div class="snap" aria-label="Record quantitative overview">
<div class="kpi-grid">
  <div class="kpi">
    <span class="kpi-label">FHIR resources</span>
    <strong class="kpi-val">${numFmt.format(vm.entryCount)}</strong>
    <span class="kpi-sub">${esc(rcDetail)}</span>
  </div>
  <div class="kpi">
    <span class="kpi-label">Logged days</span>
    <strong class="kpi-val">${numFmt.format(loggedDays)} <span class="kpi-of">/ ${numFmt.format(vm.window.days)}</span></strong>
    <span class="kpi-bar" aria-hidden="true"><i style="width:${dayPct}%"></i></span>
    <span class="kpi-sub">${dayPct}% of window · ${numFmt.format(totalDataEntries)} facts</span>
  </div>
  ${cycleTile}
  ${qrTile}
</div>
${bar}
</div>`;
}

function header(vm: ViewModel, a: Analysis, sourceLabel: string, ctx: RenderCtx): string {
  const w = vm.window;
  const p = vm.patient;
  const asGiven = ctx.origin === "pasted" ? "As given in the Bundle" : "As entered in the app";
  let who: string;
  if (p.name || p.birthDate) {
    const parts: string[] = [];
    parts.push(p.name ? `<b>${esc(p.name)}</b>` : "Name not given");
    if (p.birthDate) {
      const age = w.end ? ageOn(p.birthDate, w.end) : null;
      parts.push(`born ${esc(fmtBirth(p.birthDate))}${age != null ? ` (age ${age} at the end of the record)` : ""}`);
    } else parts.push("birth date not given");
    who = `${parts.join(", ")}. ${asGiven}; confirm identity before importing.`;
  } else who = "No name or birth date in this record. Confirm identity before importing.";
  const p2 = ctx.pasted;
  const pasted = !p2 ? "" : p2.exact
    ? p2.spelling
      ? `<details class="meta pasted-spelling" id="pasted-line"><summary>Read from a pasted Bundle with ${plural(p2.spelling, "difference")} in how it is written; nothing was lost. Shown as the codec writes the record back.</summary>${p2.spellingHtml ?? ""}</details>`
      : `<p class="meta" id="pasted-line">Read from a pasted Bundle: all ${plural(p2.resources, "resource")} carried as written. Shown as the codec writes the record back.</p>`
    : `<p class="meta" id="pasted-line">This record came from a pasted Bundle that holds more than a card can: of its ${plural(p2.resources, "resource")}, ${p2.carried} carried as written, ${p2.changed} written differently (nothing lost) and ${p2.excluded} not carried in full. Shown as the codec writes the reduced record back. <a href="../codecs/cycle-log/fit/#from=pasted" data-fit-open>Open the same Bundle in the fit page</a> to see each difference.</p>`;
  const spanText = w.days > 0 ? `${fmtRange(w.start, w.end)} (${numFmt.format(w.days)} ${w.days === 1 ? "day" : "days"})` : "No dated entries";
  const exportedText = vm.exportedAt ? ` · exported ${fmtDate(vm.exportedAt.slice(0, 10))}` : "";
  return `<header class="top">
<h1 tabindex="-1">Menstrual cycle record</h1>
<p class="who">${who}</p>
${vm.reduced ? `<p class="reduced-note" id="reduced-note"><b>This record was reduced to fit:</b> some series, entries, times of day or labels may have been omitted; everything present is verbatim as recorded.</p>` : ""}
${pasted}<p class="meta">${esc(spanText)}${esc(exportedText)} · patient-reported</p>
<p class="meta">Source: ${esc(sourceLabel)}${vm.source ? `. Source app: ${esc(vm.source.name)}${vm.source.version ? ` ${esc(vm.source.version)}` : ""}` : ""}</p>
${snapshotBlock(vm, a, ctx)}
</header>`;
}

function summary(vm: ViewModel, a: Analysis): string {
  const items = a.statements.map((s) => `<li${s.caution ? ' class="caution"' : ""}>${esc(s.text)}</li>`).join("");
  const logNotes = items
    ? `<details class="log-notes"><summary>Computed log notes (${a.statements.length})</summary>
<p class="note">Computed by this viewer from the entries; not part of the record. ${vm.reduced ? `Days without an entry on this card are treated as unknown, never as "no".` : `Days without an entry are treated as not recorded, never as "no".`}</p>
<ul class="statements">${items}</ul></details>`
    : "";
  return `<section id="summary"><h2>Summary</h2>
${endContext(vm, a)}
${contextBlock(vm)}
${figoBlock(vm, a)}
${logNotes}</section>`;
}

/** The state of things on the last day of the record, as recorded, before any cycle assessment:
 *  pregnancy, breastfeeding, contraception in effect, the latest procedure and the latest pregnancy test. */
export function endContext(vm: ViewModel, a: Analysis): string {
  const end = vm.window.end;
  const endRef = recordEndDate(vm);
  const rows: [string, string][] = [];
  const atEnd = (g: Interval["group"]) => (endRef ? vm.intervals.filter((iv) => iv.group === g && iv.start <= endRef && iv.end >= endRef) : []);
  const since = (iv: Interval) => `${iv.label}, from ${fmtDate(iv.start)} to the end of the record`;
  const preg = atEnd("pregnancy"), lact = atEnd("lactation"), contra = atEnd("contraception");
  if (preg.length) rows.push(["Pregnancy", preg.map(since).join("; ")]);
  if (lact.length) rows.push(["Breastfeeding", lact.map(since).join("; ")]);
  const anyContra = vm.intervals.filter((iv) => iv.group === "contraception");
  if (contra.length) rows.push(["Contraception", contra.map(since).join("; ")]);
  else if (anyContra.length) { const last = [...anyContra].sort((x, y) => (x.end < y.end ? -1 : 1)).at(-1)!; rows.push(["Contraception", `nothing ${recWord(vm)} after ${fmtDate(last.end)} (the last entry: ${last.label.toLowerCase()}, ${fmtRange(last.start, last.end)})`]); }
  const procs = [...vm.surgicalHistory, ...vm.procedures];
  if (procs.length) { const p = procs.at(-1)!; rows.push(["Latest procedure", `${p.label}, ${fmtPartial(p.date)}${vm.surgicalHistory.includes(p) ? " (before this record)" : ""}`]); }
  const tests = vm.days.filter((d) => d.pregTest);
  if (tests.length) { const t = tests.at(-1)!; rows.push(["Latest pregnancy test", `${TEST_NAMES[t.pregTest!].toLowerCase()}, ${fmtDate(t.date)}`]); }
  if (!rows.length) return "";
  const note = a.endPause ? `<p class="note">${esc(pauseWord(a.endPause))} is recorded to the end of the record, so the time since the last ${a.allWithdrawal ? "bleed" : "period"} is not a cycle length; the cycle findings below cover the cycles before it.</p>` : "";
  return `<h3>Context at the end of the record${end ? ` (${esc(fmtDate(end))})` : ""}</h3><dl class="facts context end-context">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${note}`;
}

/** What the person reports: shown as stated, before anything computed. */
function contextBlock(vm: ViewModel): string {
  const rows: [string, string][] = [];
  if (vm.conditions.length) rows.push(["Reported conditions", vm.conditions.map((c) => `${c.label}${c.known ? "" : " (code not recognised)"}${c.status ? `, ${c.status}` : ""}${c.onset ? `, since ${fmtPartial(c.onset)}` : ""}`).join("; ")]);
  if (vm.surgicalHistory.length) rows.push(["Surgery before this record", vm.surgicalHistory.map((p) => `${p.label}, ${fmtPartial(p.date)}`).join("; ")]);
  if (vm.source) rows.push([TERMS.source, `${vm.source.name}${vm.source.version ? ` ${vm.source.version}` : ""}`]);
  if (!rows.length) return "";
  return `<h3>Reported by the person</h3><dl class="facts context">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
}

/** The bleeding pattern in FIGO System 1 terms, with what each finding rests on, and the PCOS guideline's cycle criteria. */
function figoBlock(vm: ViewModel, a: Analysis): string {
  const f = a.figo;
  const sources = `<details class="sources"><summary>Thresholds and sources</summary><ul class="dense">
<li>FIGO System 1: frequency ${CRITERIA.figo.frequencyLow}–${CRITERIA.figo.frequencyHigh} days normal; duration ${CRITERIA.figo.durationMax} days or fewer; regularity, shortest to longest cycle, ${CRITERIA.figo.variationByAge.map((b) => `${b.max} days or less at ${b.from}–${b.to}`).join(", ")}; intermenstrual bleeding random, or early, mid or late in the cycle. FIGO calls absent bleeding amenorrhoea; this viewer reports it after ${CRITERIA.figo.absentDays} days without a period. ${esc(SOURCES.figo)} Restated in ${esc(SOURCES.figo2023)}</li>
<li>Irregular cycles, from 3 years after the first period to perimenopause: under ${CRITERIA.pcosGuideline.shortCycle} or over ${CRITERIA.pcosGuideline.longCycle} days, or fewer than ${CRITERIA.pcosGuideline.cyclesPerYear} cycles a year; from 1 year after the first period, any cycle over ${CRITERIA.pcosGuideline.veryLongCycle} days. ${esc(SOURCES.pcos)} Its diagnostic criteria build on ${esc(SOURCES.rotterdam)}</li>
<li>A day counts as a bleeding day when any of its bleeding entries says bleeding, even if another entry that day says no bleeding (such days are marked and counted under "What was recorded"), and its flow is the heaviest flow entered that day; a day with several entries (spotting in the morning, flow in the evening) is one day in every count. Basal temperature uses one reading a day for the 3-over-6 rule: the reading without a time, or else the earliest.</li>
<li>With fewer than ${CRITERIA.minCycles} cycles or periods a parameter is not assessed; with fewer than ${CRITERIA.minCyclesIrregular} when cycles are irregular, the finding is marked. Only cycles the viewer counts are used: complete, with a known start, and not doubted by the log.</li>
</ul></details>`;
  if (!f.applicable) return f.why ? `<h3>Bleeding pattern</h3><p>${esc(f.why)}</p>` : "";
  const rows = f.findings.map((x) => `<div><dt>${esc(x.parameter)}</dt><dd><span class="finding">${esc(x.value)}</span> <span class="rests">Rests on ${esc(x.evidence)}.</span>${x.caveat ? `<span class="caveat">${esc(x.caveat)}</span>` : ""}${x.note ? `<span class="finding-note">${esc(x.note)}</span>` : ""}</dd></div>`).join("");
  const scope = [f.scope, vm.reduced ? `This record was reduced to fit: flow amounts, explicit "no bleeding" days or whole series may have been removed, which can change which bleeds count as periods and which cycles can be counted.` : null].filter(Boolean);
  const pcos = f.pcos
    ? `<p class="pcos"><b>Consistent with irregular cycles</b> as the 2023 international PCOS guideline defines them (Teede 2023): ${esc(f.pcos.met.join("; "))} (${esc(f.pcos.evidence)}). The guideline's diagnostic criteria, which build on the 2003 Rotterdam criteria, include ovulatory dysfunction. This describes the log; it is not a diagnosis.</p>`
    : f.pcosNote ? `<p class="note">${esc(f.pcosNote)}</p>` : "";
  return `<h3>Bleeding pattern in FIGO terms</h3>
${scope.length ? `<p class="note figo-scope">${esc(scope.join(" "))}</p>` : ""}
<dl class="facts figo">${rows}</dl>
${pcos}${sources}`;
}

/** The screening answers as given, each beside what the log shows where it can. */
function answersSection(vm: ViewModel, a: Analysis): string {
  if (!a.answers.length) return "";
  const items = a.answers.map((x) => `<li><b>${esc(x.label)}:</b> ${esc(x.text)} <span class="note">(answered ${esc(fmtDate(x.date))}; LOINC ${esc(x.code)})</span>${x.log ? `<span class="logside${x.differs ? " differs" : ""}">${x.differs ? "Differs from the log: " : "The log: "}${esc(x.log)}${x.differs ? ". Neither is taken to be wrong." : ""}</span>` : ""}</li>`).join("");
  return `<section id="answers"><h2>Screening answers</h2>
<p class="note">Questions the person answered about their own cycles, shown as answered. They are not computed from the log; where the log speaks to the same question, it is shown beside the answer.</p>
<ul class="answers">${items}</ul></section>`;
}

/* ---------- measured menstrual fluid ---------- */

function volumeSection(vm: ViewModel, a: Analysis): string {
  if (!a.volume.length) return "";
  const bleed = a.allWithdrawal ? "bleed" : "period";
  const flowLetter = (f: number | null) => (f == null ? "" : ["none", "spotting", "light", "moderate", "heavy"][f]);
  const items = a.volume.map((r) => `<li><div class="vol-h"><b>${esc(fmtDate(r.period.start))}</b> <span class="vol-t">${r.total.toLocaleString("en-US")} mL</span> <span class="note">${r.measuredDays === r.perDay.length ? `all ${r.perDay.length} days measured` : `${r.measuredDays} of ${r.perDay.length} bleeding days measured`}</span></div><div class="perday">${r.perDay.map((x) => `<span>${x.ml == null ? "–" : x.ml}<small>${esc(flowLetter(x.flow))}</small></span>`).join("")}</div></li>`).join("");
  const blood = CRITERIA.heavyBloodLossMl;
  return `<section id="volume"><h2>Measured menstrual fluid</h2>
<p class="note">Collected with a cup and measured, in mL per day; the flow category recorded for the day is under each value ("–": no measurement that day). Per-${bleed} totals add the measured days.</p>
<ul class="volumes">${items}</ul>
<div class="notice"><p><b>Fluid is not blood.</b> Heavy menstrual bleeding is defined in trials as more than ${blood} mL of <i>blood</i> per period, measured by chemical extraction (for example Creinin 2023). A cup collects menstrual fluid, of which blood is only part: on average 36% in one study, varying from 2% to 82% between people (Fraser 1985), and about half in heavy losses (Fraser 2001). How much of these totals is blood was not measured, so the record does not say whether ${blood} mL of blood was exceeded.</p></div>
<details class="sources"><summary>Sources</summary><ul class="dense"><li>${esc(SOURCES.creinin)}</li><li>${esc(SOURCES.fraser1985)}</li><li>${esc(SOURCES.fraser2001)}</li><li>${esc(SOURCES.hallberg)}: the population study of measured menstrual blood loss.</li></ul></details></section>`;
}

/* ---------- overview: timeline chart + month calendar ---------- */

function legendBleed(vm: ViewModel, lead = ""): string {
  const it = (cls: string, label: string) => `<span class="lg"><i class="c ${cls}"></i>${label}</span>`;
  return `<p class="legend">${lead ? `<span class="lg-lead">${lead}</span>` : ""}${it("f4", "Heavy")}${it("f3", "Moderate")}${it("f2", "Light")}${it("f1", "Spotting")}${it("fb", "Bleeding, amount not given")}${it("f0", "No bleeding, recorded")}${it("nr", vm.reduced ? "Nothing on this card" : "Nothing recorded")}</p>`;
}
/** A day cell of the grid or a cycle strip: its state in the class, and in words for screen readers. */
function dayCell(vm: ViewModel, i: number, extra = ""): string {
  const d = vm.days[i];
  // a day with more than one bleeding entry (spotting in the morning, flow in the evening) shows its heaviest, with a corner mark
  const nb = d.entries.bleeding?.length ?? 0;
  return `<i class="c ${bleedClass(d)}${extra}${nb > 1 ? " multi" : ""}${d.bleedDisagree ? " disagree" : ""}" data-i="${i}" role="button" aria-label="${esc(`${fmtDate(d.date)}: ${bleedWords(d, vm.reduced)}${nb > 1 ? `, the heaviest of ${nb} bleeding entries` : ""}${d.bleedDisagree ? ", entries disagree (bleeding and no bleeding)" : ""}${extra.includes("proc") ? ", procedure day" : ""}`)}"></i>`;
}

function overviewSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  if (!vm.days.length) return "";
  charts.push({ id: "overview", draw: (w, fs) => overviewSvg(vm, a, w, fs) });
  // Month calendar: one row per calendar month, 31 day columns.
  const rows: string[] = [];
  const first = vm.window.start, last = vm.window.end;
  let y = +first.slice(0, 4), m = +first.slice(5, 7);
  const procDays = new Set(vm.procedures.map((p) => p.date));
  while (`${y}-${String(m).padStart(2, "0")}` <= last.slice(0, 7)) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    const nDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells: string[] = [];
    for (let d = 1; d <= nDays; d++) {
      const date = `${ym}-${String(d).padStart(2, "0")}`;
      if (date < first || date > last) { cells.push(`<i class="c out"></i>`); continue; }
      const i = vm.index(date);
      cells.push(dayCell(vm, i, procDays.has(date) ? " proc" : ""));
    }
    const label = m === 1 || ym === first.slice(0, 7) ? `${MONTHS[m - 1]} ${y}` : MONTHS[m - 1];
    rows.push(`<div class="cal-row"><span class="cal-m">${label}</span><div class="cal-days">${cells.join("")}</div></div>`);
    m++; if (m > 12) { m = 1; y++; }
  }
  const multi = vm.days.some((d) => (d.entries.bleeding?.length ?? 0) > 1);
  const disagree = vm.days.some((d) => d.bleedDisagree);
  const procNote = vm.procedures.length || multi ? `<p class="legend">${vm.procedures.length ? `<span class="lg"><i class="c f0 proc"></i>Procedure day (outlined)</span>` : ""}${multi ? `<span class="lg"><i class="c f2 multi"></i>More than one bleeding entry that day: the cell shows the heaviest (corner mark)</span>` : ""}${disagree ? `<span class="lg"><i class="c f1 disagree"></i>Entries for the day disagree, bleeding and no bleeding: counted as a bleeding day (diagonal stripe)</span>` : ""}</p>` : "";
  return `<section id="overview"><h2>At a glance</h2>
<div class="chart" data-chart="overview"></div>
<h3>Bleeding by day</h3>
<div class="cal" role="group" aria-label="Bleeding by day, one row per month. Arrow keys move between days; Enter opens a day."><div class="cal-row cal-head" aria-hidden="true"><span class="cal-m"></span><div class="cal-days"><span style="grid-column:1">1</span><span style="grid-column:10">10</span><span style="grid-column:20">20</span><span style="grid-column:30">30</span></div></div>${rows.join("")}</div>
${legendBleed(vm)}${procNote}
<p class="note">Tap a day to see everything recorded on it.</p></section>`;
}

function overviewSvg(vm: ViewModel, a: Analysis, w: number, rootPx: number): string {
  const fs = Math.round(rootPx * 0.8);
  const n = vm.days.length, px = w / n;
  const out: string[] = [];
  let y = 0;
  out.push(monthTicks(vm, px, fs, fs * 1.2, 9999, fs, w));
  y = fs * 1.5;
  const rowLabel = (t: string) => { const r = svgText(t, 0, y, fs, w, `fill="${INK}" font-weight="600"`); out.push(r.svg); y += r.h + fs * 0.1; };
  // bleeding
  rowLabel(a.allWithdrawal ? "Bleeding (withdrawal bleeds)" : "Bleeding");
  const bh = fs * 1.1;
  for (const e of a.episodes) {
    const x = e.s * px, wd = Math.max(2, e.span * px);
    if (e.kind === "period") out.push(`<rect x="${x}" y="${y}" width="${wd}" height="${bh}" fill="${FLOW_FILL[Math.max(2, e.peakFlow ?? 3)]}" data-i="${e.s}"/>`);
    else out.push(`<rect x="${x}" y="${y + bh * 0.55}" width="${wd}" height="${bh * 0.45}" fill="${FLOW_FILL[1]}" stroke="${FLOW_FILL[3]}" stroke-width="0.75" data-i="${e.s}"/>`);
  }
  for (const p of vm.procedures) {
    const x = vm.index(p.date) * px;
    out.push(`<path d="M${x - fs * 0.45},${y - fs * 0.35} L${x + fs * 0.45},${y - fs * 0.35} L${x},${y + fs * 0.35} Z" fill="${INK}"/>`);
  }
  y += bh + fs * 0.5;
  // procedures as text
  for (const p of vm.procedures) {
    const text = `▼ ${p.label} ${fmtShort(p.date)}`;
    const x = Math.max(0, Math.min(vm.index(p.date) * px - fs * 0.3, w - fs * 0.58 * (text.length + 1)));
    const t = svgText(text, x, y, fs, w - x, `fill="${INK}"`);
    out.push(t.svg); y += t.h + fs * 0.1;
  }
  // intervals
  for (const iv of vm.intervals) {
    const s = vm.index(iv.start), e = vm.index(iv.end);
    const x = s * px, wd = Math.max(2, (e - s + 1) * px);
    const text = `${iv.label} ${iv.start === vm.window.start ? "" : "from " + fmtShort(iv.start)}${iv.end === vm.window.end ? "" : (iv.start === vm.window.start ? "until " : " to ") + fmtShort(iv.end)}`.trim();
    const textW = fs * 0.58 * (text.length + 1);
    const fill = iv.group === "pregnancy" ? "#34495e" : iv.group === "lactation" ? "url(#dots)" : "url(#hatch)";
    const bh = fs * 0.7;
    // The label sits above the bar, starting where it starts. When it would run past the right edge,
    // it goes on the bar's own line, ending just before the bar, so it is never far from it.
    if (x + textW > w && x - fs * 0.4 >= textW) {
      out.push(`<text x="${x - fs * 0.4}" y="${y + bh / 2 + fs * 0.35}" font-size="${fs}" fill="${INK}" text-anchor="end">${esc(text)}</text>`);
      out.push(`<rect x="${x}" y="${y}" width="${wd}" height="${bh}" fill="${fill}" stroke="#34495e" stroke-width="0.75"/>`);
      y += Math.max(bh, fs) + fs * 0.6;
      continue;
    }
    const tx = Math.max(0, Math.min(x, w - textW));
    const t = svgText(text, tx, y, fs, w - tx, `fill="${INK}"`);
    out.push(t.svg); y += t.h + fs * 0.05;
    out.push(`<rect x="${x}" y="${y}" width="${wd}" height="${bh}" fill="${fill}" stroke="#34495e" stroke-width="0.75"/>`);
    y += fs * 1.2;
  }
  // entries density
  rowLabel("Days with any entry");
  let run = -1;
  for (let i = 0; i <= n; i++) {
    const has = i < n && vm.days[i].n > 0;
    if (has && run < 0) run = i;
    if (!has && run >= 0) { out.push(`<rect x="${run * px}" y="${y}" width="${Math.max(1, (i - run) * px)}" height="${fs * 0.7}" fill="#7d8894"/>`); run = -1; }
  }
  y += fs * 1.2;
  const defs = `<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#e9edf1"/><line x1="0" y1="0" x2="0" y2="6" stroke="#34495e" stroke-width="2"/></pattern>
<pattern id="dots" width="5" height="5" patternUnits="userSpaceOnUse"><rect width="5" height="5" fill="#e9edf1"/><circle cx="2.5" cy="2.5" r="1.2" fill="#34495e"/></pattern></defs>`;
  return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}" role="img" aria-label="Timeline overview">${defs}${out.join("")}</svg>`;
}

/* ---------- cycles ---------- */

function cyclesSection(vm: ViewModel, a: Analysis): string {
  const { days } = vm;
  const word = a.allWithdrawal ? "Withdrawal bleeds" : "Cycles";
  const maxLen = Math.max(...a.cycles.map((c) => c.length ?? c.daysSoFar));
  const cap = Math.max(35, Math.min(maxLen, 60));
  const ticks = [1, 7, 14, 21, 28, 35, 42, 49, 56].filter((t) => t <= cap).map((t) => `<span style="grid-column:${t}">${t}</span>`).join("");
  const rows = a.cycles.map((c) => {
    const len = c.length ?? c.daysSoFar;
    const shown = Math.min(len, cap);
    const cells: string[] = [];
    for (let k = 0; k < shown; k++) cells.push(dayCell(vm, c.s + k));
    const p = c.period;
    const bits: string[] = [];
    bits.push(c.length != null ? `<b>${c.length} days</b>` : `<b>day ${c.daysSoFar}</b> at window end`);
    bits.push(`bled ${p.span} d${p.flowKnown ? `, heavy ${p.heavyDays}` : ""}`);
    if (c.peakPain != null) bits.push(`peak pain ${c.peakPain}`);
    if (c.spotting.length) bits.push(`${plural(c.spotting.length, "spotting episode")}`);
    const notes: string[] = [];
    if (c.startUncertain) notes.push("began on the first day of the window; may have started earlier; not counted");
    if (c.suspectWhy === "gap") notes.push(`no entries for ${c.gap!.len} days (${fmtRange(days[c.gap!.s].date, days[c.gap!.e].date)}); a period may be unlogged; not counted`);
    if (c.suspectWhy === "no-negatives") notes.push(`about ${(len / c.typical!).toFixed(1)} times the usual length with no "no bleeding" entries; a period may be unlogged; not counted`);
    if (c.suspectWhy === "pregnancy") notes.push(`a pregnancy is recorded in it (${fmtRange(c.pregnancy!.start, c.pregnancy!.end)}); not a cycle length; not counted`);
    if (c.length == null && c.pregnancy) notes.push(`${c.pregnancy.label.toLowerCase()} from ${fmtDate(c.pregnancy.start)}; the days since this period are not a cycle length`);
    else if (c.length == null && a.endPause && a.endPause.start >= c.start) notes.push(`${a.endPause.label.toLowerCase()} from ${fmtDate(a.endPause.start)}; the days since this period are not a cycle length`);
    if (len > cap) notes.push(`strip shows the first ${cap} days`);
    if (p.withdrawal && !a.allWithdrawal) notes.push(`during ${p.withdrawal.toLowerCase()}`);
    return `<li class="cyc${c.used ? "" : " unused"}"><div class="cyc-h"><span class="cyc-d">${esc(fmtDate(c.start))}</span> ${bits.join(" · ")}${notes.length ? `<span class="cyc-n">${esc(notes.join("; "))}</span>` : ""}</div>
<div class="strip" style="--cols:${cap}">${cells.join("")}</div></li>`;
  }).join("");
  const spotOnly = a.cycles.length ? "" : "";
  return `<section id="cycles"><h2>${word}</h2>
<p class="note">One row per ${a.allWithdrawal ? "withdrawal bleed" : "period"}, from its first day to the day before the next. Rows marked "not counted" are left out of the length range.</p>
<div class="strip strip-axis" style="--cols:${cap}">${ticks}</div>
<ol class="cycles">${rows}</ol>${spotOnly}
${legendBleed(vm)}</section>`;
}

/* ---------- fertility ---------- */

function fertilitySection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  const has = a.present.bbt || a.present.mucus || a.present.ovTest || a.present.skinTemp;
  if (!has) return "";
  const skinIn = (c: Cycle) => vm.days.slice(c.s, c.s + (c.length ?? c.daysSoFar)).filter((d) => d.skinTemp != null).length;
  const cyc = a.cycles.filter((c) => c.fert.bbtCount + c.fert.mucusCount + c.fert.ovCount + skinIn(c) > 0);
  if (!cyc.length) return temperatureWindow(vm, a, charts);
  const unitLabel = vm.bbtUnit === "[degF]" ? "°F" : "°C";
  const openIdx = (() => {
    const withT = cyc.filter((c) => (c.fert.bbtCount >= 10 || skinIn(c) >= 10) && c.next);
    return (withT[withT.length - 1] ?? cyc[cyc.length - 1])?.idx;
  })();
  const items = cyc.map((c) => {
    const f = c.fert;
    const bits: string[] = [];
    const pause = c.length == null ? (c.pregnancy ?? (a.endPause && a.endPause.start >= c.start ? a.endPause : null)) : null;
    bits.push(c.length != null ? `${c.length} d` : `day ${c.daysSoFar}, open${pause ? `; ${pause.label.toLowerCase()} from ${fmtShort(pause.start)}` : ""}`);
    if (f.ovCount) bits.push(f.lhDay != null ? `LH positive day ${f.lhDay}` : `${plural(f.ovCount, "LH test")}, none positive`);
    if (f.mucusCount) bits.push(f.peakMucusDay != null ? `peak mucus day ${f.peakMucusDay}` : `mucus ${f.mucusCount} d, no watery or egg white`);
    if (f.bbtCount) bits.push(f.shiftDay != null ? `temperature rise day ${f.shiftDay}${f.highPhase != null ? `, high phase ${f.highPhase} d` : ""}` : `${plural(f.bbtCount, "temperature")}, no sustained rise`);
    if (!f.bbtCount && skinIn(c)) bits.push(`skin temperature ${plural(skinIn(c), "night")}`);
    const id = `fc${c.idx}`;
    charts.push({ id, draw: (w, fs) => fertilitySvg(vm, c, w, fs) });
    return `<details${c.idx === openIdx ? " open" : ""}><summary><b>${esc(fmtDate(c.start))}</b> · ${esc(bits.join(" · "))}</summary><div class="chart" data-chart="${id}"></div></details>`;
  });
  // fertility signs outside any cycle (before the first period)
  const pre = vm.days.filter((d, i) => (d.bbt != null || d.mucus || d.ovTest) && (!a.cycles.length || i < a.cycles[0].s)).length;
  const preNote = pre ? `<p class="note">${plural(pre, "day")} with fertility signs before the first recorded period ${a.cycles.length ? "are not charted here; they appear in the day view" : ""}.</p>` : "";
  const hasExcl = vm.days.some((d) => d.bbtExcluded || d.skinTempExcluded || (d.entries.bbt ?? []).some((e) => e.excluded) || (d.entries.skinTemp ?? []).some((e) => e.excluded));
  return `<section id="fertility"><h2>Fertility signs</h2>
<p class="note">One chart per cycle: ${a.present.bbt ? `basal temperature (${unitLabel})` : ""}${a.present.bbt && a.present.skinTemp ? " and, in its own panel, " : ""}${a.present.skinTemp ? `the wearable's nightly skin temperature${vm.skinTemp?.kind === "deviation" ? " (difference from its own baseline, square marks)" : ""}` : ""} with ovulation tests, cervical mucus, flow and intercourse aligned by cycle day.${a.present.bbt ? ` The rise day, coverline and high phase are computed here from basal temperature (three readings above the previous six, the third at least ${vm.bbtUnit === "[degF]" ? "0.4 °F" : "0.2 °C"} higher).` : ""}${hasExcl ? " Readings marked disturbed/excluded are drawn as hollow crossed marks and left out of the line and rise calculation." : ""}${vm.days.some((d) => (d.entries.bbt?.length ?? 0) > 1 || (d.entries.skinTemp?.length ?? 0) > 1) ? " On a day with more than one temperature reading, the line and the rise use one reading (the one without a time, else the earliest); the day's other readings are hollow marks." : ""} ${a.present.mucus ? `"Peak mucus" is the last day of the most fertile type seen in that cycle.` : ""}${reducedLine(vm)}</p>
${items.join("")}
${preNote}
${fertilityLegend(vm, a)}
</section>`;
}

/** The fertility charts' legend, one line per chart row, each line named after its row; only rows the record has. */
function fertilityLegend(vm: ViewModel, a: Analysis): string {
  const g = (inner: string, label: string) => `<span class="lg"><svg width="14" height="14" aria-hidden="true">${inner}</svg>${label}</span>`;
  const line = (lead: string, items: string) => `<p class="legend"><span class="lg-lead">${lead}</span>${items}</p>`;
  const out = [legendBleed(vm, "Flow row:")];
  if (a.present.mucus) out.push(line("Mucus row:", g(`<circle cx="7" cy="7" r="2" fill="#c7ced6"/>`, "Dry") + g(`<circle cx="7" cy="7" r="3.5" fill="#9aa6b2"/>`, "Sticky / creamy") + g(`<circle cx="7" cy="7" r="6" fill="${INK}"/>`, "Watery / egg white")));
  if (a.present.ovTest) out.push(line("LH row:", g(`<path d="M7,1 L13,13 L1,13Z" fill="${INK}"/>`, "LH positive") + g(`<path d="M7,2 L12.5,12.5 L1.5,12.5Z" fill="none" stroke="${INK}" stroke-width="1.5"/>`, "Estrogen rise") + g(`<line x1="3" x2="11" y1="7" y2="7" stroke="${INK}" stroke-width="2"/>`, "Negative") + g(`<text x="7" y="11" font-size="11" text-anchor="middle" fill="${INK}">?</text>`, "Indeterminate")));
  if (a.present.sex) out.push(line("Sex row:", g(`<circle cx="7" cy="7" r="5" fill="${INK}"/>`, "Unprotected") + g(`<circle cx="7" cy="7" r="4.5" fill="none" stroke="${INK}" stroke-width="1.5"/>`, "Protected") + g(`<rect x="3" y="3" width="8" height="8" transform="rotate(45 7 7)" fill="#6b7682"/>`, "Not stated") + g(`<line x1="4" x2="10" y1="7" y2="7" stroke="#8a94a0" stroke-width="1"/>`, "None")));
  if (a.present.pdgTest || a.present.pregTest) out.push(line(`${[a.present.pdgTest ? "PdG" : "", a.present.pregTest ? "hCG" : ""].filter(Boolean).join(" and ")} row${a.present.pdgTest && a.present.pregTest ? "s" : ""}:`, `<span class="lg">+ positive</span><span class="lg">− negative</span><span class="lg">? indeterminate</span>`));
  return out.join("\n");
}

const analyseRises = (vm: ViewModel) => { const bbt = vm.days.some((d) => d.bbt != null); return risesAcross(vm.days.map((d) => (bbt ? d.bbt : d.skinTemp)), (bbt ? vm.bbtUnit : vm.skinTemp?.unit) === "[degF]" ? 0.4 : 0.2); };

/** With no periods to divide the window into cycles (after an ablation, say), the temperatures over the whole window. */
function temperatureWindow(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  if (!a.present.bbt && !a.present.skinTemp) return "";
  charts.push({ id: "temp-window", draw: (w, fs) => fertilitySvg(vm, { idx: 0, s: 0, length: vm.days.length, daysSoFar: vm.days.length, start: vm.window.start, fert: { coverline: null, shiftDay: null } } as unknown as Cycle, w, fs, true) });
  const rises = a.tempRises.bbt.length ? a.tempRises.bbt : a.tempRises.skin;
  return `<section id="fertility"><h2>Temperature</h2>
<p class="note">No periods divide this record into cycles, so the whole window is shown.${rises.length ? ` Marks along the top are the ${rises.length} sustained rises found (three readings above the previous six, the third at least ${vm.bbtUnit === "[degF]" ? "0.4 °F" : "0.2 °C"} higher).` : ""}</p>
<div class="chart" data-chart="temp-window"></div></section>`;
}

function fertilitySvg(vm: ViewModel, c: Cycle, w: number, rootPx: number, wholeWindow = false): string {
  const fs = Math.round(rootPx * 0.75);
  const L = c.length ?? c.daysSoFar;
  const days = vm.days.slice(c.s, c.s + L);
  const G = fs * 3.4; // label gutter
  const dx = (w - G - 2) / L;
  const X = (k: number) => G + k * dx + dx / 2;
  const out: string[] = [];
  const unit = vm.bbtUnit === "[degF]" ? "°F" : "°C";
  let y = fs * 0.4;
  // A temperature panel: one series, its own scale. Basal and skin temperature are never pooled.
  // the day's other readings of the series (the line and the 3-over-6 rule use one a day; the rest are hollow marks)
  const others = (key: "bbt" | "skinTemp") => (k: number) => (days[k]!.entries[key] ?? []).slice(1).map((e) => e.num!);
  const panel = (vals: (number | null)[], title: string, u: string, opts: { cover?: number | null; shift?: number | null; signed?: boolean; more?: (k: number) => number[] }) => {
    const temps = [...vals.filter((v): v is number => v != null), ...vals.flatMap((_, k) => opts.more?.(k) ?? [])];
    if (!temps.length) return;
    const t = svgText(title, 0, y, fs, w, `fill="${INK}" font-weight="600"`);
    out.push(t.svg); y += t.h + fs * 0.2;
    const H = Math.max(fs * 7, Math.min(fs * 10, w * 0.35));
    let lo = Math.min(...temps), hi = Math.max(...temps);
    const F = u === "°F";
    const pad = F ? 0.2 : 0.1;
    lo -= pad; hi += pad;
    const Y = (v: number) => y + H - ((v - lo) / (hi - lo)) * H;
    const step = (hi - lo) > (F ? 2 : 1) ? (F ? 0.5 : 0.25) : (F ? 0.2 : 0.1);
    let labelledLast = -1e9;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const yy = Y(v);
      out.push(`<line x1="${G}" x2="${w}" y1="${yy}" y2="${yy}" stroke="#e3e7ec"/>`);
      if (Math.abs(yy - labelledLast) >= fs * 1.4) { out.push(`<text x="${G - 3}" y="${yy + fs * 0.35}" font-size="${fs * 0.9}" text-anchor="end" fill="${MUTED}">${opts.signed && v > 0.0001 ? "+" : ""}${(Math.abs(v) < 0.0001 ? 0 : v).toFixed(F ? 1 : 2)}</text>`); labelledLast = yy; }
    }
    if (opts.signed && lo < 0 && hi > 0) out.push(`<line x1="${G}" x2="${w}" y1="${Y(0)}" y2="${Y(0)}" stroke="${MUTED}" stroke-width="1"/>`);
    if (opts.cover != null) out.push(`<line x1="${G}" x2="${w}" y1="${Y(opts.cover)}" y2="${Y(opts.cover)}" stroke="${INK}" stroke-dasharray="4 3" stroke-width="1"/>`);
    if (opts.shift != null) {
      const xx = X(opts.shift - 1) - dx / 2;
      out.push(`<line x1="${xx}" x2="${xx}" y1="${y}" y2="${y + H}" stroke="${INK}" stroke-dasharray="2 3"/>`);
      out.push(`<text x="${xx + 3}" y="${y + fs}" font-size="${fs * 0.9}" fill="${INK}">rise</text>`);
    }
    let path = "", prev = -2;
    vals.forEach((v, k) => { if (v == null || opts.excl?.[k]) return; path += `${k === prev + 1 ? "L" : "M"}${X(k).toFixed(1)},${Y(v).toFixed(1)}`; prev = k; });
    out.push(`<path d="${path}" fill="none" stroke="${LINE}" stroke-width="1.5"/>`);
    const r = Math.max(1.5, Math.min(dx * 0.32, 3.5));
    vals.forEach((v, k) => {
      if (v == null) return;
      if (opts.excl?.[k]) {
        const cx = X(k), cy = Y(v);
        out.push(opts.signed ? `<rect x="${cx - r}" y="${cy - r}" width="${2 * r}" height="${2 * r}" fill="#fff" stroke="#b93815" stroke-width="1.3"/>` : `<circle cx="${cx}" cy="${cy}" r="${r + 0.4}" fill="#fff" stroke="#b93815" stroke-width="1.3"/>`);
        out.push(`<line x1="${cx - r * 0.7}" y1="${cy - r * 0.7}" x2="${cx + r * 0.7}" y2="${cy + r * 0.7}" stroke="#b93815" stroke-width="1.1"/><line x1="${cx + r * 0.7}" y1="${cy - r * 0.7}" x2="${cx - r * 0.7}" y2="${cy + r * 0.7}" stroke="#b93815" stroke-width="1.1"/>`);
      } else {
        out.push(opts.signed ? `<rect x="${X(k) - r}" y="${Y(v) - r}" width="${2 * r}" height="${2 * r}" fill="${LINE}"/>` : `<circle cx="${X(k)}" cy="${Y(v)}" r="${r}" fill="${LINE}"/>`);
      }
    });
    vals.forEach((_, k) => (opts.more?.(k) ?? []).forEach((v, j) => { const xx = X(k) + Math.min(dx * 0.3, r * 1.5) * (j % 2 ? -1 : 1); out.push(opts.signed ? `<rect x="${xx - r}" y="${Y(v) - r}" width="${2 * r}" height="${2 * r}" fill="#fff" stroke="${LINE}" stroke-width="1.2"/>` : `<circle cx="${xx}" cy="${Y(v)}" r="${r}" fill="#fff" stroke="${LINE}" stroke-width="1.2"/>`); }));
    y += H + fs * 0.6;
  };
  if (wholeWindow) {
    const rises = new Set(analyseRises(vm));
    for (const k of rises) out.push(`<path d="M${X(k) - fs * 0.35},${y} L${X(k) + fs * 0.35},${y} L${X(k)},${y + fs * 0.6}Z" fill="${INK}"/>`);
    y += fs * 0.9;
  }
  panel(days.map((d) => d.bbt), `Basal temperature, ${unit}`, unit, { cover: c.fert.coverline, shift: c.fert.shiftDay, more: others("bbt"), excl: days.map((d) => d.bbtExcluded) });
  if (vm.skinTemp) {
    const su = vm.skinTemp.unit === "[degF]" ? "°F" : "°C";
    panel(days.map((d) => d.skinTemp), vm.skinTemp.kind === "deviation" ? `Skin temperature at night, difference from the device's baseline, ${su}` : `Skin temperature at night, ${su}`, su, { signed: vm.skinTemp.kind === "deviation", more: others("skinTemp"), excl: days.map((d) => d.skinTempExcluded) });
  }
  const rowH = Math.max(fs * 1.3, Math.min(dx, fs * 1.6));
  const row = (label: string, draw: (d: DayRec, k: number, cy: number) => string) => {
    out.push(`<text x="0" y="${y + rowH / 2 + fs * 0.35}" font-size="${fs}" fill="${INK}">${label}</text>`);
    out.push(`<line x1="${G}" x2="${w}" y1="${y + rowH}" y2="${y + rowH}" stroke="#eef1f4"/>`);
    days.forEach((d, k) => { const s = draw(d, k, y + rowH / 2); if (s) out.push(s); });
    y += rowH;
  };
  const g = Math.min(dx * 0.42, fs * 0.55); // glyph half-size
  // every day's bleeding state, drawn as the "Bleeding by day" grid draws it
  const sfx = `c${c.idx}`;
  out.push(`<defs>${bleedDefs(sfx)}</defs>`);
  row("Flow", (d, k, cy) => bleedRect(bleedClass(d), G + k * dx + 0.5, cy - g, Math.max(1, dx - 1), 2 * g, sfx));
  if (days.some((d) => d.mucus)) row("Mucus", (d, k, cy) => {
    if (!d.mucus) return "";
    const q = MUCUS_ORDER.indexOf(d.mucus);
    const r = q <= 0 ? g * 0.35 : q <= 2 ? g * 0.65 : g;
    const fill = q <= 0 ? "#c7ced6" : q <= 2 ? "#9aa6b2" : INK;
    return `<circle cx="${X(k)}" cy="${cy}" r="${Math.max(1, r)}" fill="${fill}"/>`;
  });
  if (days.some((d) => d.ovTest)) row("LH", (d, k, cy) => {
    const x = X(k);
    switch (d.ovTest) {
      case "lh-surge": return `<path d="M${x},${cy - g} L${x + g},${cy + g} L${x - g},${cy + g}Z" fill="${INK}"/>`;
      case "estrogen-surge": return `<path d="M${x},${cy - g * 0.8} L${x + g * 0.85},${cy + g * 0.8} L${x - g * 0.85},${cy + g * 0.8}Z" fill="none" stroke="${INK}" stroke-width="1.2"/>`;
      case "negative": return `<line x1="${x - g * 0.7}" x2="${x + g * 0.7}" y1="${cy}" y2="${cy}" stroke="${INK}" stroke-width="1.5"/>`;
      case "indeterminate": return `<text x="${x}" y="${cy + fs * 0.35}" font-size="${fs * 0.9}" text-anchor="middle" fill="${INK}">?</text>`;
      default: return "";
    }
  });
  if (days.some((d) => d.sex)) row("Sex", (d, k, cy) => {
    const x = X(k);
    switch (d.sex) {
      case "unprotected": return `<circle cx="${x}" cy="${cy}" r="${g * 0.85}" fill="${INK}"/>`;
      case "protected": return `<circle cx="${x}" cy="${cy}" r="${g * 0.75}" fill="none" stroke="${INK}" stroke-width="1.3"/>`;
      case "unspecified": return `<rect x="${x - g * 0.6}" y="${cy - g * 0.6}" width="${g * 1.2}" height="${g * 1.2}" transform="rotate(45 ${x} ${cy})" fill="#6b7682"/>`;
      case "none": return `<line x1="${x - g * 0.5}" x2="${x + g * 0.5}" y1="${cy}" y2="${cy}" stroke="#8a94a0" stroke-width="1"/>`;
      default: return "";
    }
  });
  // a glyph on the last day stays inside the chart (its text is wider than a day at large text sizes)
  const testGlyph = (v: string | null, x0: number, cy: number) => { const x = Math.min(x0, w - fs * 0.45); return v ? `<text x="${x}" y="${cy + fs * 0.35}" font-size="${fs}" font-weight="700" text-anchor="middle" fill="${INK}">${v === "positive" ? "+" : v === "negative" ? "−" : "?"}</text>` : ""; };
  if (days.some((d) => d.pdgTest)) row("PdG", (d, k, cy) => testGlyph(d.pdgTest, X(k), cy));
  if (days.some((d) => d.pregTest)) row("hCG", (d, k, cy) => testGlyph(d.pregTest, X(k), cy));
  // cycle-day axis (months for the whole window)
  y += fs * 0.2;
  if (wholeWindow) {
    out.push(`<g transform="translate(${G},0)">${monthTicks(vm, dx, fs * 0.9, y - fs * 0.3, y, y + fs, w - G)}</g>`);
    y += fs * 1.5;
    days.forEach((_, k) => out.push(`<rect x="${G + k * dx}" y="0" width="${dx}" height="${y}" fill="transparent" data-i="${k}"/>`));
    return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}" role="img" aria-label="Temperatures over the whole window">${out.join("")}</svg>`;
  }
  for (let k = 0; k < L; k++) {
    const cd = k + 1;
    const every = dx >= fs * 1.6 ? 1 : dx * 7 >= fs * 2 ? 7 : 14;
    if (cd === 1 || cd % every === 0) {
      const edge = X(k) + fs * 0.9 > w;
      out.push(`<text x="${edge ? w : X(k)}" y="${y + fs}" font-size="${fs * 0.9}" text-anchor="${edge ? "end" : "middle"}" fill="${MUTED}">${cd}</text>`);
    }
  }
  out.push(`<text x="0" y="${y + fs}" font-size="${fs * 0.9}" fill="${MUTED}">day</text>`);
  y += fs * 1.5;
  // click targets
  days.forEach((_, k) => out.push(`<rect x="${G + k * dx}" y="0" width="${dx}" height="${y}" fill="transparent" data-i="${c.s + k}"/>`));
  return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}" role="img" aria-label="Fertility chart for the cycle starting ${esc(fmtDate(c.start))}">${out.join("")}</svg>`;
}

/* ---------- cycle-day heat map (symptoms, pain, other yes/no or coded series) ---------- */

interface HeatRow { label: string; f: (i: number) => number | null; agg: "share" | "mean" }

/** Rows of cells by cycle day: the first K days from each period's start, then the 10 days before the next. */
function cycleHeat(vm: ViewModel, a: Analysis, rows: HeatRow[], caption = true): string {
  if (!a.cycles.length || !rows.length) return "";
  const complete = a.cycles.filter((c) => c.length != null);
  const K = Math.round(Math.max(7, Math.min(25, (median(complete.map((c) => c.length!)) ?? 24) - 10)));
  const B = complete.length ? 10 : 0;
  const colsTpl = `repeat(${K},minmax(0,1fr))${B ? ` 0.5em repeat(${B},minmax(0,1fr))` : ""}`;
  const cell = (v: number | null) => {
    if (v == null) return `<i class="h hx"></i>`;
    const lvl = v <= 0 ? 0 : v <= 0.2 ? 1 : v <= 0.4 ? 2 : v <= 0.6 ? 3 : v <= 0.8 ? 4 : 5;
    return `<i class="h h${lvl}"></i>`;
  };
  const agg = (vals: number[], how: HeatRow["agg"]) => (vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length / (how === "mean" ? 10 : 1) : null);
  const series = (r: HeatRow) => {
    const fromOnset: (number | null)[] = [];
    for (let k = 0; k < K; k++) {
      const vals: number[] = [];
      for (const c of a.cycles) if (k < (c.length ?? c.daysSoFar)) { const v = r.f(c.s + k); if (r.agg === "share") vals.push(v ? 1 : 0); else if (v != null) vals.push(v); }
      fromOnset.push(agg(vals, r.agg));
    }
    const before: (number | null)[] = [];
    for (let j = B; j >= 1; j--) {
      const vals: number[] = [];
      for (const c of complete) { const v = r.f(c.s + c.length! - j); if (r.agg === "share") vals.push(v ? 1 : 0); else if (v != null) vals.push(v); }
      before.push(agg(vals, r.agg));
    }
    return `<div class="hm-cells" style="grid-template-columns:${colsTpl}">${fromOnset.map((v) => cell(v)).join("")}${B ? `<span></span>${before.map((v) => cell(v)).join("")}` : ""}</div>`;
  };
  const bleed = a.allWithdrawal ? "bleed" : "period";
  const axis = `<div class="hm-cells hm-axis" style="grid-template-columns:${colsTpl}">${[1, 7, 14, 21].filter((t) => t <= K).map((t) => `<span style="grid-column:${t}">${t}</span>`).join("")}${B ? `<span style="grid-column:${K + 2 + 3}">−7</span><span style="grid-column:${K + 2 + 9}">−1</span>` : ""}</div>`;
  return `<div class="hm"><div class="hm-row hm-head">${caption ? `<div class="hm-l">Cycle day from the start of each ${bleed}${B ? `, then days before the next ${bleed}` : ""}</div>` : ""}${axis}</div>${rows.map((r) => `<div class="hm-row"><div class="hm-l">${r.label}</div>${series(r)}</div>`).join("")}</div>`;
}
/** Every shade the heat map uses, each with what it means; for pain, the same shades for the mean score. */
function heatLegend(a: Analysis, mean = false): string {
  const n = plural(a.cycles.length, a.allWithdrawal ? "interval" : "cycle");
  const sw = (cls: string, label: string) => `<span class="lg"><i class="h${cls ? " " + cls : ""}"></i>${label}</span>`;
  const share = `<p class="legend"><span class="lg-lead">Share of the ${n} with an entry that day:</span>${sw("", "none")}${sw("h1", "up to 20%")}${sw("h2", "21–40%")}${sw("h3", "41–60%")}${sw("h4", "61–80%")}${sw("h5", "over 80%")}${sw("hx", mean ? "no cycle reaches this day, or no pain score on it" : "no cycle reaches this day")}</p>`;
  const pain = mean ? `<p class="legend"><span class="lg-lead">Pain row, the mean score that day (0–10):</span>${sw("", "0")}${sw("h1", "up to 2")}${sw("h2", "2–4")}${sw("h3", "4–6")}${sw("h4", "6–8")}${sw("h5", "over 8")}</p>` : "";
  return share + pain;
}

/* ---------- symptoms and pain ---------- */

function symptomSection(vm: ViewModel, a: Analysis): string {
  if (!a.present.symptoms && !a.present.pain) return "";
  const { days } = vm;
  const counts = new Map<string, { total: number; period: number; pre: number }>();
  days.forEach((d, i) => {
    for (const s of d.symptoms) {
      const c = counts.get(s) ?? { total: 0, period: 0, pre: 0 };
      c.total++;
      if (a.phase[i] === "period") c.period++;
      if (a.phase[i] === "pre") c.pre++;
      counts.set(s, c);
    }
  });
  const sorted = [...counts.entries()].sort((x, y) => y[1].total - x[1].total);
  const label = (k: string) => vm.labels.get(k)?.label ?? k;
  const unknownMark = (k: string) => (vm.labels.get(k)?.known === false && !/^Unrecognised code/.test(label(k)) ? ' <span class="unk">code not recognised</span>' : "");
  const bleed = a.allWithdrawal ? "bleed" : "period";
  const desc = (c: { total: number; period: number; pre: number }) =>
    `${plural(c.total, "day")}${a.cycles.length ? ` (${c.period} during ${bleed}s, ${c.pre} in the ${PARAMS.premenstrualDays} days before)` : ""}`;
  // pain: every reading counts (a day with a morning and an evening score has two); medians are over readings
  const pd = days.filter((d) => d.pain != null);
  const readings = (ds: DayRec[]) => ds.flatMap((d) => (d.entries.pain ?? []).map((e) => e.num!));
  let painLine = "";
  if (pd.length) {
    const all = readings(pd);
    const onPeriod = readings(pd.filter((d) => a.phase[vm.index(d.date)] === "period"));
    const other = readings(pd.filter((d) => a.phase[vm.index(d.date)] !== "period"));
    const zero = all.filter((v) => v === 0).length;
    const per = all.length > pd.length ? " per reading" : "";
    painLine = `<b>Pain score 0–10</b> · ${all.length > pd.length ? `${all.length} readings on ${plural(pd.length, "day")}` : plural(pd.length, "day")}${zero ? ` (${zero} explicit 0)` : ""}; ${a.cycles.length ? `during ${bleed}s median ${median(onPeriod) ?? "–"}${per}, other days median ${median(other) ?? "–"}${per}, ` : ""}highest ${Math.max(...all)}`;
  }
  const rows: HeatRow[] = [];
  const dayMean = (i: number) => { const xs = readings([days[i]]); return xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null; };
  if (pd.length) rows.push({ label: painLine, f: dayMean, agg: "mean" });
  for (const [k, c] of sorted.slice(0, 12)) rows.push({ label: `<b>${esc(label(k))}</b>${unknownMark(k)} · ${esc(desc(c))}`, f: (i) => (days[i].symptoms.includes(k) ? 1 : 0), agg: "share" });
  const heat = cycleHeat(vm, a, rows);
  const rest = heat ? sorted.slice(12) : sorted;
  const restList = rest.length ? `<ul class="dense">${rest.map(([k, c]) => `<li><b>${esc(label(k))}</b>${unknownMark(k)} · ${esc(desc(c))}</li>`).join("")}</ul>` : "";
  return `<section id="symptoms"><h2>Symptoms and pain</h2>
<p class="note">${vm.reduced ? "A symptom missing on a day means unknown, not absent." : "A symptom not logged on a day means not recorded, not absent."}${reducedLine(vm)}</p>
${heat ? heat + heatLegend(a, pd.length > 0) : painLine ? `<p>${painLine}</p>` : ""}${restList ? (heat ? "<h3>Also recorded</h3>" : "") + restList : ""}</section>`;
}

/* ---------- wellbeing ---------- */

function wellbeingSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  const series = [
    { id: "mood", name: "Mood", lo: 1, hi: 7, fmt: (v: number) => MOOD_NAMES[Math.round(v)] },
    { id: "energy", name: "Energy", lo: 1, hi: 4, fmt: (v: number) => ENERGY_NAMES[Math.round(v)] },
    { id: "sleep", name: "Sleep", lo: 0, hi: 0, fmt: (v: number) => hm(v) },
  ].filter((s) => a.present[s.id]).map((s) => ({ ...s, get: (d: DayRec): number[] => (d.entries[s.id] ?? []).map((e) => (s.id === "sleep" ? e.num! : (e.value as number))) }));
  if (!series.length) return "";
  const bleed = a.allWithdrawal ? "bleed" : "period";
  const lines = series.map((s) => {
    // every entry counts: medians are over entries, and a day with two counts twice
    const all = vm.days.flatMap((d, i) => s.get(d).map((v) => ({ v, p: a.phase[i] })));
    const nDays = vm.days.filter((d) => s.get(d).length).length;
    const med = (xs: number[]) => (xs.length ? s.fmt(median(xs)!) : "–");
    const by = (p: string) => all.filter((x) => x.p === p).map((x) => x.v);
    const phases = a.cycles.length ? `; during ${bleed}s ${med(by("period"))}, ${PARAMS.premenstrualDays} days before ${med(by("pre"))}, other days ${med(by("other"))}` : "";
    const unitWord = s.id === "sleep" ? "night" : "day";
    return `<li><b>${s.name}</b> · ${all.length > nDays ? `${all.length} entries on ${plural(nDays, unitWord)}` : plural(nDays, unitWord)}: median ${esc(med(all.map((x) => x.v)))}${all.length > nDays ? " per entry" : ""}${esc(phases)}</li>`;
  });
  charts.push({ id: "wellbeing", draw: (w, fs) => weeklyBarsSvg(vm, a, series, w, fs) });
  return `<section id="wellbeing"><h2>Mood, energy and sleep</h2>
<ul class="dense">${lines.join("")}</ul>
<div class="chart" data-chart="wellbeing"></div>
<p class="note">Weekly medians of every entry; taller bar = better mood, more energy, longer sleep. Marks along the bottom are ${bleed} weeks.${reducedLine(vm)}</p></section>`;
}

function weeklyBarsSvg(vm: ViewModel, a: Analysis, series: { id: string; name: string; get: (d: DayRec) => number[]; lo: number; hi: number }[], w: number, rootPx: number): string {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length, weeks = Math.ceil(n / 7);
  const bw = w / weeks;
  const out: string[] = [];
  let y = 0;
  const rowH = fs * 2.6;
  for (const s of series) {
    const vals: (number | null)[] = [];
    for (let k = 0; k < weeks; k++) {
      const xs = vm.days.slice(k * 7, k * 7 + 7).flatMap((d) => s.get(d));
      vals.push(median(xs));
    }
    let lo = s.lo, hi = s.hi;
    if (lo === hi) { const v = vals.filter((x): x is number => x != null); const span = Math.max(...v) - Math.min(...v) || 1; lo = Math.min(...v) - span * 0.15; hi = Math.max(...v); }
    const t = svgText(s.name, 0, y, fs, w, `fill="${INK}" font-weight="600"`);
    out.push(t.svg); y += t.h + fs * 0.1;
    out.push(`<line x1="0" x2="${w}" y1="${y + rowH}" y2="${y + rowH}" stroke="#c9d0d7"/>`);
    vals.forEach((v, k) => {
      if (v == null) return;
      const h = Math.max(1, ((v - lo) / (hi - lo || 1)) * rowH);
      out.push(`<rect x="${k * bw + 0.5}" y="${y + rowH - h}" width="${Math.max(1, bw - 1)}" height="${h}" fill="#5b7088" data-i="${k * 7}"/>`);
    });
    y += rowH + fs * 0.5;
  }
  // period weeks
  for (const p of a.periods) out.push(`<rect x="${Math.floor(p.s / 7) * bw}" y="${y}" width="${Math.max(2, bw)}" height="${fs * 0.6}" fill="${FLOW_FILL[3]}"/>`);
  y += fs * 0.9;
  return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}" role="img" aria-label="Weekly mood, energy and sleep">${out.join("")}</svg>`;
}

/* ---------- timeline strips (sex, medications) ---------- */

function stripSvg(vm: ViewModel, w: number, rootPx: number, rows: { label: string; mark: (d: DayRec) => "full" | "half" | "low" | "x" | "both" | null }[]): string {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length, px = w / n;
  const out: string[] = [];
  let y = 0;
  const h = fs * 1.4;
  for (const r of rows) {
    const t = svgText(r.label, 0, y, fs, w, `fill="${INK}"`);
    out.push(t.svg); y += t.h + fs * 0.05;
    out.push(`<rect x="0" y="${y}" width="${w}" height="${h}" fill="#f3f5f7"/>`);
    vm.days.forEach((d, i) => {
      const m = r.mark(d);
      if (!m) return;
      const x = i * px;
      if (m === "full" || m === "both") out.push(`<rect x="${x}" y="${y}" width="${Math.max(1, px)}" height="${h}" fill="#3d4b5a" data-i="${i}"/>`);
      if (m === "both") { const cx = x + px / 2, r = fs * 0.28, cy = y + h + fs * 0.35; out.push(`<path d="M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx + r},${cy - r} L${cx - r},${cy + r}" stroke="${INK}" stroke-width="1.5" data-i="${i}"/>`); }
      else if (m === "half") out.push(`<rect x="${x}" y="${y + h * 0.4}" width="${Math.max(1, px)}" height="${h * 0.6}" fill="#8796a5" data-i="${i}"/>`);
      else if (m === "low") out.push(`<rect x="${x}" y="${y + h * 0.8}" width="${Math.max(1, px)}" height="${h * 0.2}" fill="#8796a5" data-i="${i}"/>`);
      else if (m === "x") { const cx = x + px / 2, r = fs * 0.28, cy = y + h + fs * 0.35; out.push(`<path d="M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx + r},${cy - r} L${cx - r},${cy + r}" stroke="${INK}" stroke-width="1.5" data-i="${i}"/>`); }
    });
    y += h + fs * 0.8;
  }
  out.push(monthTicks(vm, px, fs * 0.9, y - fs * 0.5, y, y + fs, w));
  y += fs * 1.3;
  return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}">${out.join("")}</svg>`;
}

function sexSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  if (!a.present.sex) return "";
  const ds = vm.days.filter((d) => d.sex);
  const c = (k: string) => ds.filter((d) => d.sex === k).length;
  const parts = [["unprotected", "unprotected"], ["protected", "protected"], ["unspecified", "protection not stated"]].filter(([k]) => c(k)).map(([k, l]) => `${l} ${c(k)}`);
  const none = c("none");
  charts.push({ id: "sex", draw: (w, fs) => stripSvg(vm, w, fs, [{ label: "Intercourse by day", mark: (d) => (d.sex === "unprotected" ? "full" : d.sex === "protected" ? "half" : d.sex === "unspecified" ? "half" : d.sex === "none" ? "low" : null) }]) });
  return `<section id="sex"><h2>Sexual activity</h2>
<p>Intercourse on ${plural(ds.length - none, "day")}${parts.length ? ` (${parts.join(", ")})` : ""}${none ? `; explicitly "none" on ${plural(none, "day")}` : ""}${vm.reduced ? " on this card" : ""}.</p>
<div class="chart" data-chart="sex"></div>
<p class="note">Full bar: unprotected. Shorter bar: protected or not stated. Low mark: explicitly none.${a.present.bbt || a.present.mucus ? " Intercourse is also marked on the fertility charts." : ""}${reducedLine(vm)}</p></section>`;
}

function testsSection(vm: ViewModel): string {
  const preg = vm.days.filter((d) => d.pregTest);
  const pdg = vm.days.filter((d) => d.pdgTest);
  if (!preg.length && !pdg.length) return "";
  const list = (ds: DayRec[], get: (d: DayRec) => string | null) =>
    ds.length <= 14 ? ds.map((d) => `${fmtShort(d.date)} ${TEST_NAMES[get(d) as "positive"].toLowerCase()}`).join(", ")
      : `${ds.filter((d) => get(d) === "positive").length} positive, ${ds.filter((d) => get(d) === "negative").length} negative, ${ds.filter((d) => get(d) === "indeterminate").length} indeterminate, ${fmtRange(ds[0].date, ds[ds.length - 1].date)}`;
  const items: string[] = [];
  if (preg.length) items.push(`<li><b>Pregnancy (urine hCG)</b> · ${plural(preg.length, "test")}: ${esc(list(preg, (d) => d.pregTest))}</li>`);
  if (pdg.length) items.push(`<li><b>Progesterone metabolite (PdG)</b> · ${plural(pdg.length, "test")}: ${esc(list(pdg, (d) => d.pdgTest))}</li>`);
  return `<section id="tests"><h2>Home tests</h2><ul class="dense">${items.join("")}</ul>
<p class="note">Ovulation (LH) tests are on the fertility charts.</p></section>`;
}

function medsSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  // days, and doses: a medication taken twice on one day is two entries on one day
  const meds = new Map<string, { label: string; known: boolean; taken: DayRec[]; missed: DayRec[]; doses: number }>();
  for (const d of vm.days) for (const m of d.meds) {
    const e = meds.get(m.key) ?? { label: m.label, known: m.known, taken: [], missed: [], doses: 0 };
    const list = m.taken ? e.taken : e.missed;
    if (list.at(-1) !== d) list.push(d);
    if (m.taken) e.doses++;
    meds.set(m.key, e);
  }
  const pill = vm.days.filter((d) => d.pill != null);
  if (!meds.size && !pill.length) return "";
  const items: string[] = [];
  const rows: { label: string; mark: (d: DayRec) => "full" | "x" | "both" | null }[] = [];
  const bleed = a.allWithdrawal ? "bleed" : "period";
  if (pill.length) {
    // a day recorded both ways is in both counts, and said so
    const pv = (d: DayRec) => (d.entries.pill ?? []).map((e) => e.value);
    const missed = pill.filter((d) => pv(d).includes(false));
    const takenDays = pill.filter((d) => pv(d).includes(true));
    const bothPill = takenDays.filter((d) => missed.includes(d)).length;
    const method = vm.intervals.find((iv) => iv.kind === "combined-pill" || iv.kind === "progestin-pill");
    items.push(`<li><b>Contraceptive pill${method ? ` (${esc(method.label.toLowerCase())})` : ""}</b> · taken ${takenDays.length} days, missed ${missed.length}${missed.length ? ` (${esc(missed.map((d) => fmtShort(d.date)).join(", "))})` : ""}${bothPill ? `; ${bothPill} recorded both ways, counted in both` : ""}, ${esc(fmtRange(pill[0].date, pill[pill.length - 1].date))}</li>`);
    rows.push({ label: "Contraceptive pill", mark: (d) => { const v = pv(d); return v.includes(true) && v.includes(false) ? "both" : v.includes(true) ? "full" : v.includes(false) ? "x" : null; } });
  }
  for (const [k, m] of [...meds.entries()].sort((x, y) => y[1].taken.length - x[1].taken.length)) {
    const all = [...m.taken, ...m.missed].sort((x, y) => (x.date < y.date ? -1 : 1));
    const onPeriod = m.taken.filter((d) => a.phase[vm.index(d.date)] === "period").length;
    // a day recorded both ways (taken and not taken) is in both counts, and said so
    const both = m.taken.filter((d) => m.missed.includes(d)).length;
    items.push(`<li><b>${esc(m.label)}</b>${m.known || /^Unrecognised code/.test(m.label) ? "" : ' <span class="unk">code not recognised</span>'} · taken ${m.doses > m.taken.length ? `${m.doses} times on ${plural(m.taken.length, "day")}` : plural(m.taken.length, "day")}${a.cycles.length ? ` (${onPeriod} of them during ${bleed}s)` : ""}${m.missed.length ? `; recorded as not taken ${plural(m.missed.length, "day")}` : ""}${both ? `; ${plural(both, "day")} recorded both ways, taken and not taken, counted in both` : ""}; ${esc(fmtRange(all[0].date, all[all.length - 1].date))}</li>`);
    rows.push({ label: m.label, mark: (d) => { const fs = d.meds.filter((x) => x.key === k); const t = fs.some((x) => x.taken), n = fs.some((x) => !x.taken); return t && n ? "both" : t ? "full" : n ? "x" : null; } });
  }
  charts.push({ id: "meds", draw: (w, fs) => stripSvg(vm, w, fs, rows) });
  return `<section id="meds"><h2>Medications</h2><ul class="dense">${items.join("")}</ul>
<div class="chart" data-chart="meds"></div>
<p class="note">Bar: taken. Cross: recorded as missed or not taken. Bar and cross: recorded both ways that day. Blank: nothing ${recWord(vm)}.${reducedLine(vm)}</p></section>`;
}

/* ---------- what was recorded ---------- */

function recordedSection(vm: ViewModel, a: Analysis): string {
  // a series with more than one entry on some day counts entries and days; times of day are said where the record has them
  const items = a.tracking.map((t) => `<li><b>${esc(t.label)}</b> · ${t.entries > t.days ? `${t.entries.toLocaleString("en-US")} entries on ${plural(t.days, "day")}` : plural(t.days, "day")}, ${esc(t.first === t.last ? fmtDate(t.first!) : fmtRange(t.first!, t.last!))}${t.note ? ` · ${esc(t.note)}` : ""}${t.multiDays ? ` · ${plural(t.multiDays, "day")} with more than one entry` : ""}${t.timed ? ` · ${t.timed === t.entries ? "every entry" : `${t.timed.toLocaleString("en-US")} entries`} with a time of day` : ""}</li>`);
  if (vm.intervals.length) items.push(`<li><b>Contraception, pregnancy, breastfeeding</b> · ${plural(vm.intervals.length, "period")} of time</li>`);
  if (vm.procedures.length) items.push(`<li><b>Procedures</b> · ${vm.procedures.length}</li>`);
  if (vm.surgicalHistory.length) items.push(`<li><b>Surgery before the window</b> · ${vm.surgicalHistory.length}</li>`);
  if (vm.conditions.length) items.push(`<li><b>Reported conditions</b> · ${vm.conditions.length}</li>`);
  if (vm.answers.length) items.push(`<li><b>Screening answers</b> · ${vm.answers.length}</li>`);
  // every other series the Bundle carries: vital signs, readings with components, custom series
  for (const s of vm.otherSeries) {
    const dates = [...new Set(s.values.map((v) => v.date))].sort();
    const kind = s.vital ? "vital sign" : "series outside this viewer's categories";
    const comps = s.components?.length ? `; readings of ${[...s.components].sort((x, y) => +(y.key === BP_SYSTOLIC) - +(x.key === BP_SYSTOLIC)).map((c) => c.label.replace(/ blood pressure$/, "").toLowerCase()).join(" and ")}` : "";
    const timed = s.values.filter((v) => v.time).length;
    items.push(`<li><b>${esc(s.label)}</b> · ${esc(readingsText(s).replace(/^on /, ""))}, ${esc(dates.length === 1 ? fmtDate(dates[0]) : fmtRange(dates[0], dates[dates.length - 1]))} · ${kind}${esc(comps)}${timed ? ` · ${timed === s.values.length ? "every reading" : `${timed.toLocaleString("en-US")} readings`} with a time of day` : ""}</li>`);
  }
  const absent = a.notTracked.length
    ? vm.reduced
      ? `<p>Not on this card: ${esc(a.notTracked.join(", "))}. The record was reduced to fit, so these may have been tracked and removed.</p>`
      : `<p>No entries at all for: ${esc(a.notTracked.join(", "))}. These were not tracked; that is not the same as "none".</p>`
    : "";
  return `<section id="recorded"><h2>${vm.reduced ? "What this card holds" : "What was recorded"}</h2>
${vm.reduced ? `<p class="note">The record was reduced to fit: some things that were recorded may not be on this card, and temperatures, sleep durations and times of day may be rounded (to at most 0.1 °C and 5 minutes).</p>` : ""}
<ul class="dense">${items.join("")}</ul>
${absent}</section>`;
}

/* ---------- vital signs ---------- */

function vitalsSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  const series = vm.otherSeries.filter((s) => s.vital);
  if (!series.length) return "";
  const items = series.map((s, k) => {
    const dates = [...new Set(s.values.map((v) => v.date))].sort();
    const st = partStats(s);
    const id = `vital-${k}`;
    if (st.length) charts.push({ id, draw: (w, fs) => vitalSvg(vm, a, s, w, fs) });
    const nums = st.length
      ? ` · median ${esc(partsText(st, (p) => p.median))}; ${st.map((p) => `${esc(st.length > 1 ? p.label.replace(/ blood pressure$/, "").toLowerCase() : "range")}${st.length > 1 ? " range" : ""} ${fmtNum(p.min, p.decimals)} to ${fmtNum(p.max, p.decimals)}`).join(", ")}${st.length ? ` ${esc(st[0].unit)}` : ""} · first four weeks ${esc(partsText(st, (p) => p.first))}, last four weeks ${esc(partsText(st, (p) => p.last))}`
      : ` · ${esc(s.values.slice(0, 3).map((v) => v.text).join(", "))}`;
    return `<li><b>${esc(s.label)}</b> · ${esc(readingsText(s).replace(/^on /, ""))}, ${esc(fmtRange(dates[0], dates[dates.length - 1]))}${nums}${st.length ? `<div class="chart" data-chart="${id}"></div>` : ""}</li>`;
  }).join("");
  return `<section id="vitals"><h2>Vital signs</h2>
<p class="note">${vm.reduced ? "As on this card (readings may have been rounded or removed to fit)" : "As recorded"}, numbers only: medians, ranges, and the medians of the first and last four weeks with readings, each over readings (a day with two readings counts twice). Blood pressure is written systolic/diastolic. Each reading also appears in the day view.</p>
<ul class="series vitals">${items}</ul>
<p class="note">Each mark is one reading${series.some((s) => s.values.length > new Set(s.values.map((v) => v.date)).size) ? "; readings on the same day sit side by side within the day, in time order" : ""}${series.some((s) => isPair(s)) ? "; a blood pressure reading is a vertical bar from diastolic (bottom end) to systolic (top end)" : ""}. Marks along the bottom are periods.</p></section>`;
}
const fmtNum = (v: number, d: number) => v.toFixed(d);
/** A series drawn as one bar per reading: two quantity components in one unit (blood pressure: diastolic to systolic). */
const isPair = (s: OtherSeries) => { const p = numericParts(s); return p.length === 2 && p[0].unit === p[1].unit; };

function vitalSvg(vm: ViewModel, a: Analysis, s: OtherSeries, w: number, rootPx: number): string {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length;
  const left = fs * 3.2, pw = w - left, px = pw / n;
  const parts = numericParts(s);
  const pair = isPair(s);
  const pts: { i: number; f: number; c: number; vals: (number | null)[] }[] = s.values.map((v) => ({ i: vm.index(v.date), f: 0.5, c: 1, vals: parts.map((p) => p.get(v)) })).filter((o) => o.i >= 0 && o.i < n);
  // several readings on one day share the day's slot, side by side in time order (the values arrive in time order)
  const perDay = new Map<number, typeof pts>();
  for (const o of pts) perDay.set(o.i, [...(perDay.get(o.i) ?? []), o]);
  for (const g of perDay.values()) g.forEach((o, j) => { o.c = g.length; o.f = (j + 1) / (g.length + 1); });
  const all = pts.flatMap((o) => o.vals).filter((x): x is number => x != null);
  if (!all.length) return "";
  let lo = Math.min(...all), hi = Math.max(...all);
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.08; lo -= pad; hi += pad;
  const h = fs * 8, top = fs * 1.6;
  const Y = (v: number) => top + (1 - (v - lo) / (hi - lo)) * h;
  const out: string[] = [];
  // gridlines and labels at three round values
  const step = niceStep((hi - lo) / 4);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const y = Y(v);
    out.push(`<line x1="${left}" x2="${w}" y1="${y}" y2="${y}" stroke="#e3e7eb"/><text x="${left - 4}" y="${y + fs * 0.35}" font-size="${fs}" fill="${MUTED}" text-anchor="end">${Number(v.toFixed(6))}</text>`);
  }
  const SHAPES = ["circle", "square", "triangle"];
  for (const o of pts) {
    const x = left + (o.i + o.f) * px;
    if (pair) {
      const [a1, b1] = o.vals;
      if (a1 == null || b1 == null) continue;
      const yt = Y(Math.max(a1, b1)), yb = Y(Math.min(a1, b1)), cw = Math.max(1.5, Math.min((px * 0.8) / o.c, fs * 0.5));
      out.push(`<g data-i="${o.i}" stroke="${LINE}" stroke-width="1.4"><line x1="${x}" x2="${x}" y1="${yt}" y2="${yb}"/><line x1="${x - cw / 2}" x2="${x + cw / 2}" y1="${yt}" y2="${yt}"/><line x1="${x - cw / 2}" x2="${x + cw / 2}" y1="${yb}" y2="${yb}"/></g>`);
    } else {
      o.vals.forEach((v, j) => {
        if (v == null) return;
        const y = Y(v), r = Math.max(1.6, Math.min((px * 0.6) / o.c, fs * 0.28));
        const shape = SHAPES[j % 3];
        out.push(shape === "circle" ? `<circle cx="${x}" cy="${y}" r="${r}" fill="${LINE}" data-i="${o.i}"/>`
          : shape === "square" ? `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" fill="none" stroke="${LINE}" stroke-width="1.2" data-i="${o.i}"/>`
          : `<path d="M${x},${y - r * 1.2} L${x + r * 1.1},${y + r} L${x - r * 1.1},${y + r}Z" fill="none" stroke="${LINE}" stroke-width="1.2" data-i="${o.i}"/>`);
      });
    }
  }
  let y = top + h + fs * 0.4;
  for (const p of a.periods) out.push(`<rect x="${left + p.s * px}" y="${y}" width="${Math.max(1.5, (p.e - p.s + 1) * px)}" height="${fs * 0.5}" fill="${FLOW_FILL[3]}"/>`);
  y += fs * 0.6;
  out.push(`<g transform="translate(${left},0)">${monthTicks(vm, px, fs * 0.9, y, y + fs * 0.3, y + fs * 1.1, pw)}</g>`);
  y += fs * 1.5;
  const unit = unitLabel(parts[0].unit);
  const legend = !pair && parts.length > 1 ? ` (${parts.map((p, j) => `${SHAPES[j % 3]}: ${p.label}`).join(", ")})` : "";
  return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}" role="img" aria-label="${esc(s.label)} by day, in ${esc(unit)}${esc(legend)}"><text x="0" y="${fs * 1}" font-size="${fs}" fill="${MUTED}">${esc(unit)}</text>${out.join("")}</svg>`;
}
function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((k) => k * p).find((x) => x >= raw) ?? raw;
}

function otherSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  if (!vm.otherEntries.length && !vm.issues.length && !vm.otherSeries.some((s) => !s.vital)) return "";
  const blocks: string[] = [];
  const quantities: { id: string; name: string; get: (d: DayRec, i: number) => number | null; lo: number; hi: number }[] = [];
  const bleed = a.allWithdrawal ? "bleed" : "period";
  let heatShown = false;
  for (const s of vm.otherSeries.filter((x) => !x.vital)) {
    const byIdx = new Map<number, typeof s.values>();
    for (const v of s.values) { const i = vm.index(v.date); byIdx.set(i, [...(byIdx.get(i) ?? []), v]); }
    const dates = s.values.map((v) => v.date).sort();
    const span = fmtRange(dates[0], dates[dates.length - 1]);
    const nDays = byIdx.size;
    const head = `<b>${esc(s.label)}</b>${s.labelled || /^Unrecognised code/.test(s.label) ? "" : ' <span class="unk">code not recognised</span>'} · ${plural(nDays, "day")}, ${esc(span)}`;
    const inPhase = (pred: (i: number) => boolean) => { let all = 0, period = 0, pre = 0; for (const [i] of byIdx) if (pred(i)) { all++; if (a.phase[i] === "period") period++; if (a.phase[i] === "pre") pre++; } return a.cycles.length ? ` (${period} during ${bleed}s, ${pre} in the ${PARAMS.premenstrualDays} days before)` : ""; };
    const nums = s.values.filter((v) => v.kind === "quantity" && v.num != null);
    if (nums.length === s.values.length && nums.length) {
      const unit = unitText(s.values[0].unit);
      const xs = nums.map((v) => v.num!);
      const r3 = (v: number) => String(Math.round(v * 1000) / 1000);
      blocks.push(`<li>${head} · median ${esc(r3(median(xs)!))} ${esc(unit)}, range ${esc(r3(Math.min(...xs)))} to ${esc(r3(Math.max(...xs)))} ${esc(unit)}</li>`);
      quantities.push({ id: s.key, name: s.label, get: (_d, i) => { const v = byIdx.get(i); return v ? v[0].num ?? null : null; }, lo: 0, hi: 0 });
      continue;
    }
    if (s.values.every((v) => v.kind === "boolean")) {
      const yes = s.values.filter((v) => v.bool).length, no = s.values.length - yes;
      const heat = cycleHeat(vm, a, [{ label: `"Yes" by cycle day`, f: (i) => (byIdx.get(i)?.some((v) => v.bool) ? 1 : 0), agg: "share" }], !heatShown);
      heatShown ||= !!heat;
      blocks.push(`<li>${head} · yes on ${yes}${inPhase((i) => !!byIdx.get(i)?.some((v) => v.bool))}, no on ${no}${heat}</li>`);
      continue;
    }
    const c = new Map<string, number>();
    for (const v of s.values) c.set(v.text, (c.get(v.text) ?? 0) + 1);
    const top = [...c.entries()].sort((x, y) => y[1] - x[1]);
    const counts = top.slice(0, 8).map(([t, n]) => `${t} ${n}`).join(", ") + (top.length > 8 ? ", …" : "");
    const heat = cycleHeat(vm, a, top.slice(0, 3).map(([t]) => ({ label: esc(t), f: (i: number) => (byIdx.get(i)?.some((v) => v.text === t) ? 1 : 0), agg: "share" as const })), !heatShown);
    heatShown ||= !!heat;
    blocks.push(`<li>${head} · ${esc(counts)}${heat}</li>`);
  }
  if (quantities.length) charts.push({ id: "other-q", draw: (w, fs) => weeklyBarsSvg(vm, a, quantities, w, fs) });
  // group identical texts: "Sexual activity: Solo sex · 6 days: Mar 16, May 7, …"
  const groups = new Map<string, (string | null)[]>();
  for (const u of vm.otherEntries) groups.set(u.text, [...(groups.get(u.text) ?? []), u.date]);
  const list = [...groups.entries()].slice(0, 100).map(([text, ds]) => {
    const dated = ds.filter((d): d is string => !!d);
    const when = dated.length ? ` · ${plural(dated.length, "day")}: ${dated.slice(0, 8).map((d) => fmtShort(d) + (d.slice(0, 4) !== vm.window.start.slice(0, 4) || dated.some((x) => x.slice(0, 4) !== d.slice(0, 4)) ? ` ${d.slice(0, 4)}` : "")).join(", ")}${dated.length > 8 ? ", …" : ""}` : "";
    return `<li>${esc(text)}${esc(when)}</li>`;
  }).join("");
  const more = groups.size > 100 ? `<li>… and ${groups.size - 100} more kinds</li>` : "";
  const issues = vm.issues.map((t) => `<li>${esc(t)}</li>`).join("");
  const anyHeat = blocks.some((b) => b.includes('class="hm"'));
  return `<section id="other"><h2>Other entries</h2>
<p class="note">Recorded series and values outside the categories above, shown with the labels the record gives them. Each also appears in the day view.${reducedLine(vm)}</p>
${blocks.length ? `<ul class="series">${blocks.join("")}</ul>${anyHeat ? heatLegend(a) : ""}` : ""}
${quantities.length ? `<div class="chart" data-chart="other-q"></div><p class="note">Weekly medians of the measured series above. Marks along the bottom are ${bleed} weeks.</p>` : ""}
${list ? `<h3>Values outside this viewer's lists</h3><ul class="dense">${list}${more}</ul>` : ""}
${issues ? `<h3>Inconsistencies</h3><ul class="dense">${issues}</ul>` : ""}</section>`;
}

export { addDays };
