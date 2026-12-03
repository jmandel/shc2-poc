/**
 * Calendar import. A person drops or pastes an iCalendar (.ics) export; importIcs (codecs/cycle-year
 * import-ics.ts) runs here, in the page, and turns the events whose titles are about bleeding into a
 * bleeding-only record. The page shows what was matched and what was skipped and why, lets the person choose
 * the window and say how completely they logged it, then encodes the record with the codec's own
 * encoder (shc_encode) and opens it in the viewer with its card and QR code. Nothing is sent anywhere.
 *
 *   #sample   start with the bundled sample calendar
 */
import { importIcs, type ImportReport } from "../../codecs/cycle-year/import-ics.ts";
import { CALENDAR_YEAR_ICS } from "../../codecs/cycle-year/calendar-sample.ts";
import { addDays, dayDiff, MAX_DAYS, type CycleYear } from "../../codecs/cycle-year/model.ts";
import { pack } from "../../src/card.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../src/transport.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { fmtRange } from "../../viewer/src/dates.ts";
import { qrToSvg, encodeQr } from "../../src/qr.ts";
import { encodeModelJson } from "../../site/shared/codec.ts";
import { CODEC_ID, esc, loadModules, missingFeatures, num, type Modules } from "../../site/shared/runtime.ts";

const app = document.getElementById("app")!;
let mods: Modules;
let text = "";
let fileLabel = "";
let win: { start: string; days: number } | null = null;

type Status = "complete" | "incomplete" | "unsure" | "";
interface Coverage { all: Status; gap: { on: boolean; start: string; end: string; status: Exclude<Status, ""> } }
let cov: Coverage = { all: "", gap: { on: false, start: "", end: "", status: "incomplete" } };

function intro(): string {
  return `<div class="pagehead"><h1>Import a calendar</h1>
<p class="lede">Many people keep their periods in a calendar. Turn the period days in a calendar export into a record, with its card and QR code.</p>
<p>The file is read here, in this browser; it never leaves it and nothing is sent anywhere. Only events whose titles are about bleeding are used; everything else in the calendar is ignored.</p></div>
<section id="input"><h2>1. The calendar file</h2>
<div class="drop" id="drop">
<p>Drop an <code>.ics</code> file here, choose one, or paste its text. Google Calendar, Apple Calendar and Outlook export this format.</p>
<p class="actions"><label class="button small" for="file">Choose a file</label><input type="file" id="file" accept=".ics,text/calendar" hidden>
<button type="button" class="small" id="sample">Use the sample calendar</button></p>
<label class="note" for="paste">Or paste the calendar's text</label>
<textarea id="paste" rows="4" spellcheck="false" placeholder="BEGIN:VCALENDAR…"></textarea>
<p class="actions"><button type="button" class="small" id="read">Read the pasted text</button></p>
</div></section>
<section id="report"></section>
<section id="settings"></section>
<section id="result"></section>`;
}

function reportHtml(r: ImportReport, m: CycleYear): string {
  const unrelated = r.events - r.matchedEvents - new Set(r.skipped.map((s) => s.uid)).size;
  const skipped = r.skipped.length
    ? `<h3>Skipped, with the reason</h3><div class="tablewrap"><table class="skipped"><thead><tr><th>Event title</th><th>Why it was not used</th></tr></thead><tbody>${r.skipped.map((s) => `<tr><td>${esc(s.summary || "(no title)")}</td><td>${esc(s.reason)}</td></tr>`).join("")}</tbody></table></div>` : "";
  const merged = r.merged.length ? `<p class="note">On ${r.merged.length} day${r.merged.length > 1 ? "s" : ""} several events disagreed; the most specific was kept (${esc(r.merged.slice(0, 3).map((x) => `${x.date}: ${x.kept}`).join(", "))}${r.merged.length > 3 ? ", …" : ""}).</p>` : "";
  const states = new Map<string, number>();
  for (const v of m.bleeding) if (v) states.set(v, (states.get(v) ?? 0) + 1);
  return `<h2>2. What was found</h2>
<ul class="dense">
<li>${num.format(r.events)} events in ${esc(fileLabel)}.</li>
<li><b>${num.format(r.matchedEvents)} events used</b>, covering <b>${num.format(r.bleedingDays)} bleeding days</b>${states.size ? ` (${[...states].map(([k, n]) => `${esc(k)} ${n}`).join(", ")})` : ""}.</li>
${r.outsideWindow ? `<li>${num.format(r.outsideWindow)} days fall outside the window chosen below and are left out.</li>` : ""}
<li>${num.format(r.skipped.length)} skipped with a reason, ${num.format(Math.max(0, unrelated))} not about bleeding.</li>
</ul>
${skipped}${merged}
<p class="note">A calendar holds only the days something was entered. The record says nothing about the other days: they are "not recorded", not "no bleeding", unless you state below that the log is complete.</p>`;
}

function settingsHtml(m: CycleYear): string {
  const end = addDays(m.start, m.days - 1);
  const opt = (v: Status, label: string) => `<label class="opt"><input type="radio" name="all" value="${v}"${cov.all === v ? " checked" : ""}> <span>${label}</span></label>`;
  return `<h2>3. The window and how completely you logged it</h2>
<div class="window-row"><label>First day <input type="date" id="start" value="${m.start}"></label><label>Last day <input type="date" id="end" value="${end}"></label></div>
<p class="note">${num.format(m.days)} days. A record covers at most ${MAX_DAYS}.</p>
<fieldset><legend>For this whole window, did you enter every day you bled?</legend>
${opt("complete", "Yes, every bleeding day is in the calendar")}${opt("incomplete", "No, some are missing")}${opt("unsure", "I'm not sure")}${opt("", "Don't say")}
</fieldset>
<fieldset><legend>Except for part of it</legend>
<label class="opt"><input type="checkbox" id="gap"${cov.gap.on ? " checked" : ""}> <span>For part of the window the answer is different (for example, you stopped for the summer)</span></label>
<div class="window-row"${cov.gap.on ? "" : " hidden"} id="gaprow"><label>From <input type="date" id="gstart" value="${cov.gap.start || m.start}"></label><label>To <input type="date" id="gend" value="${cov.gap.end || end}"></label>
<label>That part is <select id="gstatus">${(["incomplete", "unsure", "complete"] as const).map((s) => `<option value="${s}"${cov.gap.status === s ? " selected" : ""}>${s === "incomplete" ? "missing some days" : s === "unsure" ? "not sure" : "complete"}</option>`).join("")}</select></label></div>
</fieldset>
<p class="note">What you state here travels with the record. A viewer may then show the unlogged days of a complete range as "no bleeding, inferred from your statement", and does not measure cycles across a range you say is incomplete.</p>
<p class="actions"><button type="button" class="primary" id="make">Make the record and its card</button></p>`;
}

/** The person's statements as coverage entries: the whole window, with the named part cut out of it. */
function coverage(m: CycleYear): CycleYear["coverage"] {
  const out: CycleYear["coverage"] = [];
  const last = m.days - 1;
  const g = cov.gap.on ? { s: Math.max(0, dayDiff(m.start, cov.gap.start)), e: Math.min(last, dayDiff(m.start, cov.gap.end)) } : null;
  const gap = g && g.s <= g.e ? g : null;
  const whole = (s: number, e: number) => { if (cov.all && s <= e) out.push({ series: "bleeding", start: s, end: e, status: cov.all }); };
  if (!gap) whole(0, last);
  else {
    whole(0, gap.s - 1);
    out.push({ series: "bleeding", start: gap.s, end: gap.e, status: cov.gap.status });
    whole(gap.e + 1, last);
  }
  return out;
}

let current: { model: CycleYear; report: ImportReport } | null = null;

function run() {
  if (!text) return;
  try {
    current = importIcs(text, win ? { window: win } : {});
  } catch (e) {
    document.getElementById("report")!.innerHTML = `<h2>2. What was found</h2><p class="error" role="alert">This does not read as an iCalendar file: ${esc((e as Error).message)}</p>`;
    document.getElementById("settings")!.innerHTML = "";
    return;
  }
  const { model, report } = current;
  win = { start: model.start, days: model.days };
  document.getElementById("report")!.innerHTML = reportHtml(report, model);
  document.getElementById("settings")!.innerHTML = report.bleedingDays || report.matchedEvents ? settingsHtml(model) : `<p class="notice">No events about bleeding were found, so there is no record to make.</p>`;
  document.getElementById("result")!.innerHTML = "";
}

async function make() {
  if (!current) return;
  const model: CycleYear = { ...current.model, coverage: coverage(current.model) };
  const out = document.getElementById("result")!;
  const enc = await encodeModelJson(mods.codec, JSON.stringify(model));
  if (enc.status !== 0) {
    out.innerHTML = `<h2>4. The record</h2><p class="error" role="alert">The codec could not make a card from this record (${esc(enc.statusName)}): ${esc(enc.text)}</p>`;
    return;
  }
  const card = pack({ codec: { id: CODEC_ID }, input: enc.bytes });
  const digits = bytesToDigits(card);
  const root = new URL("../", location.href).href.replace(/#.*$/, "");
  let qr = null;
  try { qr = encodeQr([{ mode: "byte", data: `${root}#${SCHEME}` }, { mode: "numeric", data: digits }], { ecLevel: "L" }); } catch { /* too large for a QR code */ }
  out.innerHTML = `<h2>4. The record</h2><div class="result">
<p class="big">A card of <b id="card-bytes">${num.format(card.length)}</b> bytes${qr ? `, a Version ${qr.version} QR code` : ", too large for any QR code"}.</p>
<p class="actions"><a class="button primary" id="open" href="../view/#${SCHEME}${digits}">Open the record in the viewer</a></p>
${qr ? `<div class="qr" role="img" aria-label="QR code for the imported record, Version ${qr.version}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` : ""}
<p class="note">The viewer opens the record from this card on this device and shows its QR code, its FHIR Bundle and a link to copy. Nothing has been stored or sent.</p>
${shareHtml("copy-link", toLinkText(card, root + "#"), `${root}#${SCHEME}`.length + digits.length)}</div>`;
  // the shared picture's caption: the record's dates and how to open it (an imported record has no name)
  await bindShare(out, "copy-link", qr, [`Cycle record, ${fmtRange(model.start, addDays(model.start, model.days - 1))}`, "Open with a phone camera"]);
  document.body.dataset.ready = String(Number(document.body.dataset.ready ?? 0) + 1);
}

function load(t: string, label: string) {
  text = t;
  fileLabel = label;
  win = null;
  cov = { all: "", gap: { on: false, start: "", end: "", status: "incomplete" } };
  run();
  document.getElementById("report")!.scrollIntoView({ block: "start" });
}

async function boot() {
  const missing = missingFeatures();
  if (missing) { app.innerHTML = `<div class="pagehead"><h1>Import a calendar</h1></div><p class="error" role="alert">${esc(missing)}</p>`; return; }
  app.innerHTML = intro();
  mods = await loadModules();
  const drop = document.getElementById("drop")!;
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", async (e) => {
    e.preventDefault(); drop.classList.remove("over");
    const f = e.dataTransfer?.files?.[0];
    if (f) load(await f.text(), `the file ${f.name}`);
  });
  (document.getElementById("file") as HTMLInputElement).addEventListener("change", async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) load(await f.text(), `the file ${f.name}`);
  });
  document.getElementById("sample")!.addEventListener("click", () => {
    // the sample's statements: every bleeding day logged, except over the summer
    load(CALENDAR_YEAR_ICS, "the sample calendar");
    cov = { all: "complete", gap: { on: true, start: "2026-06-12", end: "2026-08-27", status: "incomplete" } };
    win = { start: "2026-01-01", days: 365 };
    run();
  });
  document.getElementById("read")!.addEventListener("click", () => {
    const t = (document.getElementById("paste") as HTMLTextAreaElement).value;
    if (t.trim()) load(t, "the pasted text");
  });
  app.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === "start" || t.id === "end") {
      const s = (document.getElementById("start") as HTMLInputElement).value, en = (document.getElementById("end") as HTMLInputElement).value;
      if (s && en && en >= s) { win = { start: s, days: Math.min(MAX_DAYS, dayDiff(s, en) + 1) }; run(); }
    }
    if (t.name === "all") cov.all = t.value as Status;
    if (t.id === "gap") { cov.gap.on = t.checked; document.getElementById("gaprow")!.hidden = !t.checked; }
    if (t.id === "gstart") cov.gap.start = t.value;
    if (t.id === "gend") cov.gap.end = t.value;
    if (t.id === "gstatus") cov.gap.status = t.value as Coverage["gap"]["status"];
  });
  app.addEventListener("click", (e) => { if ((e.target as HTMLElement).id === "make") void make(); });
  if (location.hash === "#sample") document.getElementById("sample")!.click();
  document.body.dataset.ready = "0";
}

boot().catch((e) => {
  console.error(e);
  app.insertAdjacentHTML("beforeend", `<p class="error" role="alert">This page could not start: ${esc((e as Error).message)}</p>`);
});
