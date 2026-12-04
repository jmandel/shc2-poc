/**
 * render.ts — the page, as plain DOM (HTML strings + SVG drawn at the measured
 * pixel width). Sections appear only when the Bundle has data for them.
 */
import { addDays, fmtDate, fmtRange, fmtShort, median, MONTHS } from "./dates.ts";
import { fmtPartial, PARAMS, risesAcross, type Analysis, type Cycle, type Episode } from "./derive.ts";
import { CRITERIA, SOURCES } from "./figo.ts";
import { coverageOn, type DayRec, type OtherSeries, type ViewModel } from "./transform.ts";
import { numericParts, partStats, partsText } from "./vitals.ts";
import {
  ENERGY_NAMES, FLOW_NAMES, MOOD_NAMES, MUCUS_NAMES, MUCUS_ORDER, OVTEST_NAMES, SEX_NAMES, TEST_NAMES, unitLabel,
} from "./vocab.ts";

export const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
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
  const style = month >= fs * 2.1 ? 3 : month >= fs * 0.85 ? 1 : 0;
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
  if (d.bleedInferred) return "fi";
  return "nr";
}
const FLOW_FILL = ["#ffffff", "#f1d3cc", "#d4877a", "#a8463a", "#5e1a12"];
const BLEED_UNSPEC = "#a8463a";
const INK = "#1d2733";
const MUTED = "#5b6673";
const LINE = "#2c4a6e";

/* ---------- page ---------- */

export function renderRecord(vm: ViewModel, a: Analysis, sourceLabel: string): { html: string; charts: Chart[] } {
  const charts: Chart[] = [];
  const parts: string[] = [];
  parts.push(header(vm, sourceLabel));
  parts.push(summary(vm, a));
  parts.push(answersSection(vm, a));
  parts.push(yearSection(vm, a, charts));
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

function header(vm: ViewModel, sourceLabel: string): string {
  const w = vm.window;
  const p = vm.patient;
  let who: string;
  if (p.name || p.birthDate) {
    const parts: string[] = [];
    parts.push(p.name ? `<b>${esc(p.name)}</b>` : "Name not given");
    if (p.birthDate) {
      const age = ageOn(p.birthDate, w.end);
      parts.push(`born ${esc(fmtBirth(p.birthDate))}${age != null ? ` (age ${age} at the end of the record)` : ""}`);
    } else parts.push("birth date not given");
    who = `${parts.join(", ")}. As entered in the app; confirm identity before importing.`;
  } else who = "No name or birth date in this record. Confirm identity before importing.";
  const subj = vm.subjectProblems.count || vm.patient.count > 1
    ? `<p class="meta caution-line">${vm.patient.count > 1 ? `This record contains ${vm.patient.count} Patient resources. ` : ""}${vm.subjectProblems.count ? `${plural(vm.subjectProblems.count, "entry", "entries")} refer to someone other than this record's Patient; they are shown together with the rest, not separated.` : ""}</p>` : "";
  return `<header class="top">
<h1>Menstrual cycle record</h1>
<p class="who">${who}</p>
${vm.reduced ? `<p class="reduced-note" id="reduced-note"><b>This record was reduced to fit.</b> Values may be coarser than logged, and some tracked series may be absent.</p>` : ""}
${subj}<p class="meta">${esc(fmtRange(w.start, w.end))} (${w.days} days${w.declared ? "" : ", from the first and last entry"}) · ${vm.entryCount.toLocaleString("en-US")} entries · patient-reported</p>
<p class="meta">Source: ${esc(sourceLabel)}${vm.source ? `. Exported from ${esc(vm.source.name)}${vm.source.version ? ` ${esc(vm.source.version)}` : ""}` : ""}</p>
</header>`;
}

function summary(vm: ViewModel, a: Analysis): string {
  const items = a.statements.map((s) => `<li${s.caution ? ' class="caution"' : ""}>${esc(s.text)}</li>`).join("");
  return `<section id="summary"><h2>Summary</h2>
${contextBlock(vm)}
${figoBlock(a)}
<h3>From the log</h3>
<p class="note">Computed by this viewer from the entries; not part of the record. Days without an entry are treated as not recorded, never as "no", except where the bleeding log is stated to be complete.</p>
<ul class="statements">${items}</ul></section>`;
}

/** What the person reports, and their statements about the logging: shown as stated, before anything computed. */
function contextBlock(vm: ViewModel): string {
  const rows: [string, string][] = [];
  if (vm.conditions.length) rows.push(["Reported conditions", vm.conditions.map((c) => `${c.label}${c.known ? "" : " (code not recognised)"}${c.status ? `, ${c.status}` : ""}${c.onset ? `, since ${fmtPartial(c.onset)}` : ""}`).join("; ")]);
  if (vm.surgicalHistory.length) rows.push(["Surgery before this record", vm.surgicalHistory.map((p) => `${p.label}, ${fmtPartial(p.date)}`).join("; ")]);
  if (vm.coverage.length) rows.push(["Logging, as stated", vm.coverage.map((c) => `${c.label} ${c.status === "complete" ? "complete" : c.status === "incomplete" ? "incomplete" : "unsure"} ${fmtRange(c.start, c.end)}`).join("; ")]);
  if (vm.source) rows.push(["Exported from", `${vm.source.name}${vm.source.version ? ` ${vm.source.version}` : ""}`]);
  if (!rows.length) return "";
  return `<h3>Reported by the person</h3><dl class="facts context">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
}

/** The bleeding pattern in FIGO System 1 terms, with what each finding rests on, and the PCOS guideline's cycle criteria. */
function figoBlock(a: Analysis): string {
  const f = a.figo;
  const sources = `<details class="sources"><summary>Thresholds and sources</summary><ul class="dense">
<li>FIGO System 1: frequency ${CRITERIA.figo.frequencyLow}–${CRITERIA.figo.frequencyHigh} days normal; duration ${CRITERIA.figo.durationMax} days or fewer; regularity, shortest to longest cycle, ${CRITERIA.figo.variationByAge.map((b) => `${b.max} days or less at ${b.from}–${b.to}`).join(", ")}; intermenstrual bleeding random, or early, mid or late in the cycle. FIGO calls absent bleeding amenorrhoea; this viewer reports it after ${CRITERIA.figo.absentDays} days without a period. ${esc(SOURCES.figo)} Restated in ${esc(SOURCES.figo2023)}</li>
<li>Irregular cycles, from 3 years after the first period to perimenopause: under ${CRITERIA.pcosGuideline.shortCycle} or over ${CRITERIA.pcosGuideline.longCycle} days, or fewer than ${CRITERIA.pcosGuideline.cyclesPerYear} cycles a year; from 1 year after the first period, any cycle over ${CRITERIA.pcosGuideline.veryLongCycle} days. ${esc(SOURCES.pcos)} Its diagnostic criteria build on ${esc(SOURCES.rotterdam)}</li>
<li>Findings resting on fewer than ${CRITERIA.minCycles} cycles (${CRITERIA.minCyclesIrregular} when cycles are irregular) are marked. Only cycles the viewer counts are used: complete, with a known start, and not doubted by the log or by the stated completeness of the log.</li>
</ul></details>`;
  if (!f.applicable) return f.why ? `<h3>Bleeding pattern</h3><p>${esc(f.why)}</p>` : "";
  const rows = f.findings.map((x) => `<div><dt>${esc(x.parameter)}</dt><dd><span class="finding">${esc(x.value)}</span> <span class="rests">Rests on ${esc(x.evidence)}.</span>${x.caveat ? `<span class="caveat">${esc(x.caveat)}</span>` : ""}</dd></div>`).join("");
  const pcos = f.pcos
    ? `<p class="pcos"><b>Consistent with irregular cycles</b> as the 2023 international PCOS guideline defines them (Teede 2023): ${esc(f.pcos.met.join("; "))} (${esc(f.pcos.evidence)}). The guideline's diagnostic criteria, which build on the 2003 Rotterdam criteria, include ovulatory dysfunction. This describes the log; it is not a diagnosis.</p>`
    : f.pcosNote ? `<p class="note">${esc(f.pcosNote)}</p>` : "";
  return `<h3>Bleeding pattern in FIGO terms</h3>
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
<p class="note">Collected with a cup and measured, in mL per day; the flow category recorded for the day is under each value ("–": no measurement that day). Per-${bleed} totals add the measured days.${vm.coverage.some((c) => c.series === "volume") ? ` The volume log is stated to be ${vm.coverage.filter((c) => c.series === "volume").map((c) => `${c.status} for ${fmtRange(c.start, c.end)}`).join("; ")}.` : ""}</p>
<ul class="volumes">${items}</ul>
<div class="notice"><p><b>Fluid is not blood.</b> Heavy menstrual bleeding is defined in trials as more than ${blood} mL of <i>blood</i> per period, measured by chemical extraction (for example Creinin 2023). A cup collects menstrual fluid, of which blood is only part: on average 36% in one study, varying from 2% to 82% between people (Fraser 1985), and about half in heavy losses (Fraser 2001). How much of these totals is blood was not measured, so the record does not say whether ${blood} mL of blood was exceeded.</p></div>
<details class="sources"><summary>Sources</summary><ul class="dense"><li>${esc(SOURCES.creinin)}</li><li>${esc(SOURCES.fraser1985)}</li><li>${esc(SOURCES.fraser2001)}</li><li>${esc(SOURCES.hallberg)}: the population study of measured menstrual blood loss.</li></ul></details></section>`;
}

/* ---------- year: overview chart + month calendar ---------- */

function legendBleed(inferred = false): string {
  const it = (cls: string, label: string) => `<span class="lg"><i class="c ${cls}"></i>${label}</span>`;
  return `<p class="legend">${it("f4", "Heavy")}${it("f3", "Moderate")}${it("f2", "Light")}${it("f1", "Spotting")}${it("fb", "Bleeding, amount not given")}${it("f0", "No bleeding (recorded)")}${inferred ? it("fi", "No bleeding, inferred: the log is stated to be complete") : ""}${it("nr", "Nothing recorded")}</p>`;
}

function yearSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  const { days } = vm;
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
      const rec = days[i];
      const proc = procDays.has(date) ? " proc" : "";
      cells.push(`<i class="c ${bleedClass(rec)}${proc}" data-i="${i}" title="${esc(fmtDate(date))}"></i>`);
    }
    const label = m === 1 || ym === first.slice(0, 7) ? `${MONTHS[m - 1]} ${y}` : MONTHS[m - 1];
    rows.push(`<div class="cal-row"><span class="cal-m">${label}</span><div class="cal-days">${cells.join("")}</div></div>`);
    m++; if (m > 12) { m = 1; y++; }
  }
  const procNote = vm.procedures.length ? `<p class="legend"><span class="lg"><i class="c f0 proc"></i>Procedure day (outlined)</span></p>` : "";
  return `<section id="year"><h2>Year at a glance</h2>
<div class="chart" data-chart="overview"></div>
<h3>Bleeding by day</h3>
<div class="cal"><div class="cal-row cal-head"><span class="cal-m"></span><div class="cal-days"><span style="grid-column:1">1</span><span style="grid-column:10">10</span><span style="grid-column:20">20</span><span style="grid-column:30">30</span></div></div>${rows.join("")}</div>
${legendBleed(vm.days.some((d) => d.bleedInferred))}${procNote}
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
    const tx = Math.max(0, Math.min(x, w - fs * 0.58 * (text.length + 1)));
    const t = svgText(text, tx, y, fs, w - tx, `fill="${INK}"`);
    out.push(t.svg); y += t.h + fs * 0.05;
    const fill = iv.group === "pregnancy" ? "#34495e" : iv.group === "lactation" ? "url(#dots)" : "url(#hatch)";
    out.push(`<rect x="${x}" y="${y}" width="${wd}" height="${fs * 0.7}" fill="${fill}" stroke="#34495e" stroke-width="0.75"/>`);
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
  return `<svg width="${w}" height="${Math.ceil(y)}" viewBox="0 0 ${w} ${Math.ceil(y)}" role="img" aria-label="Year overview">${defs}${out.join("")}</svg>`;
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
    for (let k = 0; k < shown; k++) { const i = c.s + k; cells.push(`<i class="c ${bleedClass(days[i])}" data-i="${i}"></i>`); }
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
    if (c.suspectWhy === "stated" && c.statement) notes.push(`the bleeding log for ${fmtRange(c.statement.start, c.statement.end)} is stated to be ${c.statement.status === "unsure" ? "uncertain" : "incomplete"}; not counted`);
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
${legendBleed(vm.days.some((d) => d.bleedInferred))}</section>`;
}

/* ---------- fertility ---------- */

function fertilitySection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  const has = a.present.bbt || a.present.mucus || a.present.ovTest || a.present.skinTemp;
  if (!has) return "";
  const skinIn = (c: Cycle) => vm.days.slice(c.s, c.s + (c.length ?? c.daysSoFar)).filter((d) => d.skinTemp != null).length;
  const cyc = a.cycles.filter((c) => c.fert.bbtCount + c.fert.mucusCount + c.fert.ovCount + skinIn(c) > 0);
  if (!cyc.length) return temperatureYear(vm, a, charts);
  const unitLabel = vm.bbtUnit === "[degF]" ? "°F" : "°C";
  const openIdx = (() => {
    const withT = cyc.filter((c) => (c.fert.bbtCount >= 10 || skinIn(c) >= 10) && c.next);
    return (withT[withT.length - 1] ?? cyc[cyc.length - 1])?.idx;
  })();
  const items = cyc.map((c) => {
    const f = c.fert;
    const bits: string[] = [];
    bits.push(c.length != null ? `${c.length} d` : `day ${c.daysSoFar}, open`);
    if (f.ovCount) bits.push(f.lhDay != null ? `LH positive day ${f.lhDay}` : `LH tests ${f.ovCount}, none positive`);
    if (f.mucusCount) bits.push(f.peakMucusDay != null ? `peak mucus day ${f.peakMucusDay}` : `mucus ${f.mucusCount} d, no watery or egg white`);
    if (f.bbtCount) bits.push(f.shiftDay != null ? `temperature rise day ${f.shiftDay}${f.highPhase != null ? `, high phase ${f.highPhase} d` : ""}` : `${f.bbtCount} temperatures, no sustained rise`);
    if (!f.bbtCount && skinIn(c)) bits.push(`skin temperature ${skinIn(c)} nights`);
    const id = `fc${c.idx}`;
    charts.push({ id, draw: (w, fs) => fertilitySvg(vm, c, w, fs) });
    return `<details${c.idx === openIdx ? " open" : ""}><summary><b>${esc(fmtDate(c.start))}</b> · ${esc(bits.join(" · "))}</summary><div class="chart" data-chart="${id}"></div></details>`;
  });
  // fertility signs outside any cycle (before the first period)
  const pre = vm.days.filter((d, i) => (d.bbt != null || d.mucus || d.ovTest) && (!a.cycles.length || i < a.cycles[0].s)).length;
  const preNote = pre ? `<p class="note">${plural(pre, "day")} with fertility signs before the first recorded period ${a.cycles.length ? "are not charted here; they appear in the day view" : ""}.</p>` : "";
  return `<section id="fertility"><h2>Fertility signs</h2>
<p class="note">One chart per cycle: ${a.present.bbt ? `basal temperature (${unitLabel})` : ""}${a.present.bbt && a.present.skinTemp ? " and, in its own panel, " : ""}${a.present.skinTemp ? `the wearable's nightly skin temperature${vm.skinTemp?.kind === "deviation" ? " (difference from its own baseline, square marks)" : ""}` : ""} with ovulation tests, cervical mucus, flow and intercourse aligned by cycle day.${a.present.bbt ? ` The rise day, coverline and high phase are computed here from basal temperature (three readings above the previous six, the third at least ${vm.bbtUnit === "[degF]" ? "0.4 °F" : "0.2 °C"} higher).` : ""} ${a.present.mucus ? `"Peak mucus" is the last day of the most fertile type seen in that cycle.` : ""}</p>
${items.join("")}
${preNote}
<p class="legend"><span class="lg"><svg width="14" height="14"><path d="M7,1 L13,13 L1,13Z" fill="${INK}"/></svg>LH positive</span><span class="lg"><svg width="14" height="14"><path d="M7,2 L12.5,12.5 L1.5,12.5Z" fill="none" stroke="${INK}" stroke-width="1.5"/></svg>Estrogen rise</span><span class="lg"><svg width="14" height="14"><line x1="3" x2="11" y1="7" y2="7" stroke="${INK}" stroke-width="2"/></svg>Negative</span>
<span class="lg"><svg width="14" height="14"><circle cx="7" cy="7" r="2" fill="#c7ced6"/></svg>Dry</span><span class="lg"><svg width="14" height="14"><circle cx="7" cy="7" r="3.5" fill="#9aa6b2"/></svg>Sticky / creamy</span><span class="lg"><svg width="14" height="14"><circle cx="7" cy="7" r="6" fill="${INK}"/></svg>Watery / egg white</span>
<span class="lg"><svg width="14" height="14"><circle cx="7" cy="7" r="5" fill="${INK}"/></svg>Unprotected</span><span class="lg"><svg width="14" height="14"><circle cx="7" cy="7" r="4.5" fill="none" stroke="${INK}" stroke-width="1.5"/></svg>Protected</span><span class="lg"><svg width="14" height="14"><rect x="3" y="3" width="8" height="8" transform="rotate(45 7 7)" fill="#6b7682"/></svg>Not stated</span></p>
</section>`;
}

const analyseRises = (vm: ViewModel) => { const bbt = vm.days.some((d) => d.bbt != null); return risesAcross(vm.days.map((d) => (bbt ? d.bbt : d.skinTemp)), (bbt ? vm.bbtUnit : vm.skinTemp?.unit) === "[degF]" ? 0.4 : 0.2); };

/** With no periods to divide the year into cycles (after an ablation, say), the temperatures over the whole window. */
function temperatureYear(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  if (!a.present.bbt && !a.present.skinTemp) return "";
  charts.push({ id: "temp-year", draw: (w, fs) => fertilitySvg(vm, { idx: 0, s: 0, length: vm.days.length, daysSoFar: vm.days.length, start: vm.window.start, fert: { coverline: null, shiftDay: null } } as unknown as Cycle, w, fs, true) });
  const rises = a.tempRises.bbt.length ? a.tempRises.bbt : a.tempRises.skin;
  return `<section id="fertility"><h2>Temperature</h2>
<p class="note">No periods divide this record into cycles, so the whole window is shown.${rises.length ? ` Marks along the top are the ${rises.length} sustained rises found (three readings above the previous six, the third at least ${vm.bbtUnit === "[degF]" ? "0.4 °F" : "0.2 °C"} higher).` : ""}</p>
<div class="chart" data-chart="temp-year"></div></section>`;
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
  const panel = (vals: (number | null)[], title: string, u: string, opts: { cover?: number | null; shift?: number | null; signed?: boolean }) => {
    const temps = vals.filter((v): v is number => v != null);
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
    vals.forEach((v, k) => { if (v == null) return; path += `${k === prev + 1 ? "L" : "M"}${X(k).toFixed(1)},${Y(v).toFixed(1)}`; prev = k; });
    out.push(`<path d="${path}" fill="none" stroke="${LINE}" stroke-width="1.5"/>`);
    const r = Math.max(1.5, Math.min(dx * 0.32, 3.5));
    vals.forEach((v, k) => { if (v != null) out.push(opts.signed ? `<rect x="${X(k) - r}" y="${Y(v) - r}" width="${2 * r}" height="${2 * r}" fill="${LINE}"/>` : `<circle cx="${X(k)}" cy="${Y(v)}" r="${r}" fill="${LINE}"/>`); });
    y += H + fs * 0.6;
  };
  if (wholeWindow) {
    const rises = new Set(analyseRises(vm));
    for (const k of rises) out.push(`<path d="M${X(k) - fs * 0.35},${y} L${X(k) + fs * 0.35},${y} L${X(k)},${y + fs * 0.6}Z" fill="${INK}"/>`);
    y += fs * 0.9;
  }
  panel(days.map((d) => d.bbt), `Basal temperature, ${unit}`, unit, { cover: c.fert.coverline, shift: c.fert.shiftDay });
  if (vm.skinTemp) {
    const su = vm.skinTemp.unit === "[degF]" ? "°F" : "°C";
    panel(days.map((d) => d.skinTemp), vm.skinTemp.kind === "deviation" ? `Skin temperature at night, difference from the device's baseline, ${su}` : `Skin temperature at night, ${su}`, su, { signed: vm.skinTemp.kind === "deviation" });
  }
  const rowH = Math.max(fs * 1.3, Math.min(dx, fs * 1.6));
  const row = (label: string, draw: (d: DayRec, k: number, cy: number) => string) => {
    out.push(`<text x="0" y="${y + rowH / 2 + fs * 0.35}" font-size="${fs}" fill="${INK}">${label}</text>`);
    out.push(`<line x1="${G}" x2="${w}" y1="${y + rowH}" y2="${y + rowH}" stroke="#eef1f4"/>`);
    days.forEach((d, k) => { const s = draw(d, k, y + rowH / 2); if (s) out.push(s); });
    y += rowH;
  };
  const g = Math.min(dx * 0.42, fs * 0.55); // glyph half-size
  row("Flow", (d, k, cy) => {
    const cls = bleedClass(d);
    if (cls === "nr") return "";
    const x = G + k * dx + 0.5;
    if (cls === "f0") return `<circle cx="${X(k)}" cy="${cy}" r="${Math.max(1, g * 0.3)}" fill="#8a94a0"/>`;
    const fill = cls === "fb" ? BLEED_UNSPEC : FLOW_FILL[+cls.slice(1)];
    return `<rect x="${x}" y="${cy - g}" width="${Math.max(1, dx - 1)}" height="${2 * g}" fill="${fill}" stroke="${FLOW_FILL[3]}" stroke-width="0.5"/>`;
  });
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
  const testGlyph = (v: string | null, x: number, cy: number) => v ? `<text x="${x}" y="${cy + fs * 0.35}" font-size="${fs}" font-weight="700" text-anchor="middle" fill="${INK}">${v === "positive" ? "+" : v === "negative" ? "−" : "?"}</text>` : "";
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
  const cell = (v: number | null, how: HeatRow["agg"] = "share") => {
    if (v == null) return how === "mean" ? `<i class="h"></i>` : `<i class="h hx"></i>`;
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
    return `<div class="hm-cells" style="grid-template-columns:${colsTpl}">${fromOnset.map((v) => cell(v, r.agg)).join("")}${B ? `<span></span>${before.map((v) => cell(v, r.agg)).join("")}` : ""}</div>`;
  };
  const bleed = a.allWithdrawal ? "bleed" : "period";
  const axis = `<div class="hm-cells hm-axis" style="grid-template-columns:${colsTpl}">${[1, 7, 14, 21].filter((t) => t <= K).map((t) => `<span style="grid-column:${t}">${t}</span>`).join("")}${B ? `<span style="grid-column:${K + 2 + 3}">−7</span><span style="grid-column:${K + 2 + 9}">−1</span>` : ""}</div>`;
  return `<div class="hm"><div class="hm-row hm-head">${caption ? `<div class="hm-l">Cycle day from the start of each ${bleed}${B ? `, then days before the next ${bleed}` : ""}</div>` : ""}${axis}</div>${rows.map((r) => `<div class="hm-row"><div class="hm-l">${r.label}</div>${series(r)}</div>`).join("")}</div>`;
}
function heatLegend(a: Analysis, mean = false): string {
  const n = `${a.cycles.length} ${a.allWithdrawal ? "intervals" : "cycles"}`;
  return `<p class="legend"><span class="lg"><i class="h h1"></i>logged in up to 20% of ${n}</span><span class="lg"><i class="h h3"></i>41–60%</span><span class="lg"><i class="h h5"></i>over 80%</span>${mean ? `<span class="lg">(pain: mean score ÷ 10)</span>` : ""}<span class="lg"><i class="h hx"></i>no cycle reaches this day</span></p>`;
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
  const pd = days.filter((d) => d.pain != null);
  let painLine = "";
  if (pd.length) {
    const onPeriod = pd.filter((d) => a.phase[vm.index(d.date)] === "period").map((d) => d.pain!);
    const other = pd.filter((d) => a.phase[vm.index(d.date)] !== "period").map((d) => d.pain!);
    painLine = `<b>Pain score 0–10</b> · ${plural(pd.length, "day")}${pd.some((d) => d.pain === 0) ? ` (${pd.filter((d) => d.pain === 0).length} explicit 0)` : ""}; ${a.cycles.length ? `during ${bleed}s median ${median(onPeriod) ?? "–"}, other days median ${median(other) ?? "–"}, ` : ""}highest ${Math.max(...pd.map((d) => d.pain!))}`;
  }
  const rows: HeatRow[] = [];
  if (pd.length) rows.push({ label: painLine, f: (i) => days[i].pain, agg: "mean" });
  for (const [k, c] of sorted.slice(0, 12)) rows.push({ label: `<b>${esc(label(k))}</b>${unknownMark(k)} · ${esc(desc(c))}`, f: (i) => (days[i].symptoms.includes(k) ? 1 : 0), agg: "share" });
  const heat = cycleHeat(vm, a, rows);
  const rest = heat ? sorted.slice(12) : sorted;
  const restList = rest.length ? `<ul class="dense">${rest.map(([k, c]) => `<li><b>${esc(label(k))}</b>${unknownMark(k)} · ${esc(desc(c))}</li>`).join("")}</ul>` : "";
  return `<section id="symptoms"><h2>Symptoms and pain</h2>
<p class="note">A symptom not logged on a day means not recorded, not absent.</p>
${heat ? heat + heatLegend(a, pd.length > 0) : painLine ? `<p>${painLine}</p>` : ""}${restList ? (heat ? "<h3>Also recorded</h3>" : "") + restList : ""}</section>`;
}

/* ---------- wellbeing ---------- */

function wellbeingSection(vm: ViewModel, a: Analysis, charts: Chart[]): string {
  const series = [
    { id: "mood", name: "Mood", get: (d: DayRec) => d.mood, lo: 1, hi: 7, fmt: (v: number) => MOOD_NAMES[Math.round(v)] },
    { id: "energy", name: "Energy", get: (d: DayRec) => d.energy, lo: 1, hi: 4, fmt: (v: number) => ENERGY_NAMES[Math.round(v)] },
    { id: "sleep", name: "Sleep", get: (d: DayRec) => d.sleep, lo: 0, hi: 0, fmt: (v: number) => hm(v) },
  ].filter((s) => a.present[s.id]);
  if (!series.length) return "";
  const bleed = a.allWithdrawal ? "bleed" : "period";
  const lines = series.map((s) => {
    const all = vm.days.map((d, i) => ({ v: s.get(d), p: a.phase[i] })).filter((x) => x.v != null) as { v: number; p: string | null }[];
    const med = (xs: number[]) => (xs.length ? s.fmt(median(xs)!) : "–");
    const by = (p: string) => all.filter((x) => x.p === p).map((x) => x.v);
    const phases = a.cycles.length ? `; during ${bleed}s ${med(by("period"))}, ${PARAMS.premenstrualDays} days before ${med(by("pre"))}, other days ${med(by("other"))}` : "";
    return `<li><b>${s.name}</b> · ${plural(all.length, s.id === "sleep" ? "night" : "day")}: median ${esc(med(all.map((x) => x.v)))}${esc(phases)}</li>`;
  });
  charts.push({ id: "wellbeing", draw: (w, fs) => weeklyBarsSvg(vm, a, series, w, fs) });
  return `<section id="wellbeing"><h2>Mood, energy and sleep</h2>
<ul class="dense">${lines.join("")}</ul>
<div class="chart" data-chart="wellbeing"></div>
<p class="note">Weekly medians; taller bar = better mood, more energy, longer sleep. Marks along the bottom are ${bleed} weeks.</p></section>`;
}

function weeklyBarsSvg(vm: ViewModel, a: Analysis, series: { id: string; name: string; get: (d: DayRec, i: number) => number | null; lo: number; hi: number }[], w: number, rootPx: number): string {
  const fs = Math.round(rootPx * 0.75);
  const n = vm.days.length, weeks = Math.ceil(n / 7);
  const bw = w / weeks;
  const out: string[] = [];
  let y = 0;
  const rowH = fs * 2.6;
  for (const s of series) {
    const vals: (number | null)[] = [];
    for (let k = 0; k < weeks; k++) {
      const xs = vm.days.slice(k * 7, k * 7 + 7).map((d, j) => s.get(d, k * 7 + j)).filter((v): v is number => v != null);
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

/* ---------- year strips (sex, medications) ---------- */

function stripSvg(vm: ViewModel, w: number, rootPx: number, rows: { label: string; mark: (d: DayRec) => "full" | "half" | "low" | "x" | null }[]): string {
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
      if (m === "full") out.push(`<rect x="${x}" y="${y}" width="${Math.max(1, px)}" height="${h}" fill="#3d4b5a" data-i="${i}"/>`);
      else if (m === "half") out.push(`<rect x="${x}" y="${y + h * 0.4}" width="${Math.max(1, px)}" height="${h * 0.6}" fill="#8796a5" data-i="${i}"/>`);
      else if (m === "low") out.push(`<rect x="${x}" y="${y + h * 0.8}" width="${Math.max(1, px)}" height="${h * 0.2}" fill="#8796a5" data-i="${i}"/>`);
      else { const cx = x + px / 2, r = fs * 0.28, cy = y + h + fs * 0.35; out.push(`<path d="M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx + r},${cy - r} L${cx - r},${cy + r}" stroke="${INK}" stroke-width="1.5" data-i="${i}"/>`); }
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
<p>Intercourse on ${plural(ds.length - none, "day")}${parts.length ? ` (${parts.join(", ")})` : ""}${none ? `; explicitly "none" on ${plural(none, "day")}` : ""}.</p>
<div class="chart" data-chart="sex"></div>
<p class="note">Full bar: unprotected. Shorter bar: protected or not stated. Low mark: explicitly none.${a.present.bbt || a.present.mucus ? " Intercourse is also marked on the fertility charts." : ""}</p></section>`;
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
  const meds = new Map<string, { label: string; known: boolean; taken: DayRec[]; missed: DayRec[] }>();
  for (const d of vm.days) for (const m of d.meds) {
    const e = meds.get(m.key) ?? { label: m.label, known: m.known, taken: [], missed: [] };
    (m.taken ? e.taken : e.missed).push(d);
    meds.set(m.key, e);
  }
  const pill = vm.days.filter((d) => d.pill != null);
  if (!meds.size && !pill.length) return "";
  const items: string[] = [];
  const rows: { label: string; mark: (d: DayRec) => "full" | "x" | null }[] = [];
  const bleed = a.allWithdrawal ? "bleed" : "period";
  if (pill.length) {
    const missed = pill.filter((d) => d.pill === false);
    const method = vm.intervals.find((iv) => iv.kind === "combined-pill" || iv.kind === "progestin-pill");
    items.push(`<li><b>Contraceptive pill${method ? ` (${esc(method.label.toLowerCase())})` : ""}</b> · taken ${pill.length - missed.length} days, missed ${missed.length}${missed.length ? ` (${esc(missed.map((d) => fmtShort(d.date)).join(", "))})` : ""}, ${esc(fmtRange(pill[0].date, pill[pill.length - 1].date))}</li>`);
    rows.push({ label: "Contraceptive pill", mark: (d) => (d.pill === true ? "full" : d.pill === false ? "x" : null) });
  }
  for (const [k, m] of [...meds.entries()].sort((x, y) => y[1].taken.length - x[1].taken.length)) {
    const all = [...m.taken, ...m.missed].sort((x, y) => (x.date < y.date ? -1 : 1));
    const onPeriod = m.taken.filter((d) => a.phase[vm.index(d.date)] === "period").length;
    items.push(`<li><b>${esc(m.label)}</b>${m.known || /^Unrecognised code/.test(m.label) ? "" : ' <span class="unk">code not recognised</span>'} · taken ${plural(m.taken.length, "day")}${m.missed.length ? `, recorded as not taken ${m.missed.length}` : ""}${a.cycles.length ? ` (${onPeriod} during ${bleed}s)` : ""}, ${esc(fmtRange(all[0].date, all[all.length - 1].date))}</li>`);
    rows.push({ label: m.label, mark: (d) => { const f = d.meds.find((x) => x.key === k); return f ? (f.taken ? "full" : "x") : null; } });
  }
  charts.push({ id: "meds", draw: (w, fs) => stripSvg(vm, w, fs, rows) });
  return `<section id="meds"><h2>Medications</h2><ul class="dense">${items.join("")}</ul>
<div class="chart" data-chart="meds"></div>
<p class="note">Bar: taken. Cross: recorded as missed or not taken. Blank: nothing recorded.</p></section>`;
}

/* ---------- what was recorded ---------- */

function recordedSection(vm: ViewModel, a: Analysis): string {
  const items = a.tracking.map((t) => `<li><b>${esc(t.label)}</b> · ${plural(t.days, "day")}, ${esc(t.first === t.last ? fmtDate(t.first!) : fmtRange(t.first!, t.last!))}${t.note ? ` · ${esc(t.note)}` : ""}</li>`);
  if (vm.intervals.length) items.push(`<li><b>Contraception, pregnancy, breastfeeding</b> · ${plural(vm.intervals.length, "period")} of time</li>`);
  if (vm.procedures.length) items.push(`<li><b>Procedures</b> · ${vm.procedures.length}</li>`);
  if (vm.surgicalHistory.length) items.push(`<li><b>Surgery before the window</b> · ${vm.surgicalHistory.length}</li>`);
  if (vm.conditions.length) items.push(`<li><b>Reported conditions</b> · ${vm.conditions.length}</li>`);
  if (vm.coverage.length) items.push(`<li><b>Statements about the logging</b> · ${vm.coverage.length}</li>`);
  if (vm.answers.length) items.push(`<li><b>Screening answers</b> · ${vm.answers.length}</li>`);
  return `<section id="recorded"><h2>What was recorded</h2>
<ul class="dense">${items.join("")}</ul>
${a.notTracked.length ? `<p>No entries at all for: ${esc(a.notTracked.join(", "))}. These were not tracked; that is not the same as "none".</p>` : ""}</section>`;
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
    return `<li><b>${esc(s.label)}</b> · ${plural(dates.length, "day")}, ${esc(fmtRange(dates[0], dates[dates.length - 1]))}${nums}${st.length ? `<div class="chart" data-chart="${id}"></div>` : ""}</li>`;
  }).join("");
  return `<section id="vitals"><h2>Vital signs</h2>
<p class="note">As recorded, numbers only: medians, ranges, and the medians of the first and last four weeks with readings. Blood pressure is written systolic/diastolic. Each reading also appears in the day view.</p>
<ul class="series vitals">${items}</ul>
<p class="note">Each mark is one day's reading${series.some((s) => isPair(s)) ? "; a blood pressure reading is a vertical bar from diastolic (bottom end) to systolic (top end)" : ""}. Marks along the bottom are periods.</p></section>`;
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
  const pts: { i: number; vals: (number | null)[] }[] = s.values.map((v) => ({ i: vm.index(v.date), vals: parts.map((p) => p.get(v)) })).filter((o) => o.i >= 0 && o.i < n);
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
    const x = left + (o.i + 0.5) * px;
    if (pair) {
      const [a1, b1] = o.vals;
      if (a1 == null || b1 == null) continue;
      const yt = Y(Math.max(a1, b1)), yb = Y(Math.min(a1, b1)), cw = Math.max(1.5, Math.min(px * 0.8, fs * 0.5));
      out.push(`<g data-i="${o.i}" stroke="${LINE}" stroke-width="1.4"><line x1="${x}" x2="${x}" y1="${yt}" y2="${yb}"/><line x1="${x - cw / 2}" x2="${x + cw / 2}" y1="${yt}" y2="${yt}"/><line x1="${x - cw / 2}" x2="${x + cw / 2}" y1="${yb}" y2="${yb}"/></g>`);
    } else {
      o.vals.forEach((v, j) => {
        if (v == null) return;
        const y = Y(v), r = Math.max(1.6, Math.min(px * 0.6, fs * 0.28));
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
<p class="note">Recorded series and values outside the categories above, shown with the labels the record gives them. Each also appears in the day view.</p>
${blocks.length ? `<ul class="series">${blocks.join("")}</ul>${anyHeat ? heatLegend(a) : ""}` : ""}
${quantities.length ? `<div class="chart" data-chart="other-q"></div><p class="note">Weekly medians of the measured series above. Marks along the bottom are ${bleed} weeks.</p>` : ""}
${list ? `<h3>Values outside this viewer's lists</h3><ul class="dense">${list}${more}</ul>` : ""}
${issues ? `<h3>Inconsistencies</h3><ul class="dense">${issues}</ul>` : ""}</section>`;
}

/* ---------- one day ---------- */

export function dayDetail(vm: ViewModel, a: Analysis, i: number): string {
  const d = vm.days[i];
  if (!d) return "";
  const rows: [string, string][] = [];
  const cyc = [...a.cycles].reverse().find((c) => c.s <= i);
  if (cyc && i < cyc.s + (cyc.length ?? cyc.daysSoFar)) rows.push(["Cycle day", `${i - cyc.s + 1} (computed)`]);
  rows.push(["Bleeding", d.bleeding === true ? "Yes" : d.bleeding === false ? "No (recorded)" : d.bleedInferred ? "Not recorded; no bleeding inferred, because the bleeding log is stated to be complete here" : "Not recorded"]);
  if (d.flow != null) rows.push(["Flow", FLOW_NAMES[d.flow]]);
  if (d.volume != null) rows.push(["Measured fluid", `${d.volume} mL`]);
  if (d.pain != null) rows.push(["Pain score", `${d.pain} of 10`]);
  if (d.symptoms.length) rows.push(["Symptoms", d.symptoms.map((s) => vm.labels.get(s)?.label ?? s).join(", ")]);
  if (d.bbt != null) rows.push(["Basal temperature", `${d.bbt} ${vm.bbtUnit === "[degF]" ? "°F" : "°C"}${d.bbtTime ? ` at ${d.bbtTime}` : ""}`]);
  if (d.skinTemp != null && vm.skinTemp) rows.push([vm.skinTemp.kind === "deviation" ? "Skin temperature, from baseline" : "Skin temperature", `${vm.skinTemp.kind === "deviation" && d.skinTemp > 0 ? "+" : ""}${d.skinTemp} ${vm.skinTemp.unit === "[degF]" ? "°F" : "°C"}`]);
  for (const x of vm.answers.filter((x) => x.date === d.date)) rows.push([`Answered: ${x.label}`, x.text]);
  if (d.mucus) rows.push(["Cervical mucus", MUCUS_NAMES[d.mucus]]);
  if (d.ovTest) rows.push(["Ovulation test", OVTEST_NAMES[d.ovTest]]);
  if (d.pdgTest) rows.push(["PdG test", TEST_NAMES[d.pdgTest]]);
  if (d.pregTest) rows.push(["Pregnancy test", TEST_NAMES[d.pregTest]]);
  if (d.sex) rows.push(["Sexual activity", SEX_NAMES[d.sex]]);
  if (d.mood != null) rows.push(["Mood", MOOD_NAMES[d.mood]]);
  if (d.energy != null) rows.push(["Energy", ENERGY_NAMES[d.energy]]);
  if (d.sleep != null) rows.push(["Sleep", hm(d.sleep)]);
  if (d.pill != null) rows.push(["Contraceptive pill", d.pill ? "Taken" : "Missed"]);
  for (const m of d.meds) rows.push([m.taken ? "Medication taken" : "Medication not taken", m.label]);
  for (const p of vm.procedures.filter((p) => p.date === d.date)) rows.push(["Procedure", p.label]);
  for (const iv of vm.intervals.filter((iv) => iv.start <= d.date && d.date <= iv.end)) rows.push([iv.group === "contraception" ? "Contraception" : "Status", iv.label]);
  for (const o of d.other) rows.push(["Other", o]);
  const nothing = d.n === 0 ? `<p>No entries on this day.</p>` : "";
  return `<div class="dp-h"><h2>${esc(fmtDate(d.date))}</h2><button type="button" data-close>Close</button></div>${nothing}<dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
}

export { addDays };
