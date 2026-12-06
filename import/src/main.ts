/**
 * Calendar import. A person drops or pastes an iCalendar (.ics) export; importIcs (codecs/cycle-log
 * import-ics.ts) runs here, in the page, and turns the events whose titles are about bleeding into a
 * bleeding-only record. The page shows what was matched and what was skipped and why, lets the person choose
 * the window, then encodes the record with the codec's own
 * encoder (shc_encode) and opens it in the viewer with its card and QR code. Nothing is sent anywhere.
 *
 *   #sample   start with the bundled sample calendar
 */
import { importIcs, type ImportReport } from "../../codecs/cycle-log/import-ics.ts";
import { CALENDAR_YEAR_ICS } from "../../codecs/cycle-log/calendar-sample.ts";
import { addDays, datedSpan, dayDiff, MAX_DAYS, type CycleLog } from "../../codecs/cycle-log/model-lib.ts";
import { pack } from "../../src/card.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../src/transport.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { fmtRange } from "../../viewer/src/dates.ts";
import { qrToSvg, encodeQr } from "../../src/qr.ts";
import { encodeModelJson } from "../../site/shared/codec.ts";
import { CODEC_SHA256, esc, loadCodec, missingFeatures, num, type CodecModule } from "../../site/shared/runtime.ts";
import { looksLikeCalendar, unmatchedTitles, watchingMatcher, type Unmatched } from "./ignored.ts";
import { ruleText } from "./rule.ts";

const app = document.getElementById("app")!;
let mod: CodecModule;
let text = "";
let fileLabel = "";
let win: { start: string; days: number } | null = null;
/** The window was chosen (by the person, or by the sample); otherwise it follows the days found. */
let winChosen = false;
/** Titles the person ticked as bleeding days, among those the title rule does not use. */
let ticked = new Set<string>();
let seen: { unmatched: Unmatched[]; ticked: Unmatched[] } = { unmatched: [], ticked: [] };

function intro(): string {
  return `<div class="pagehead"><h1>Import a calendar</h1>
<p class="lede">Many people keep their periods in a calendar. Turn the period days in a calendar export into a record, with its card and QR code.</p>
<p>The file is read here, in this browser; it never leaves it and nothing is sent anywhere. Only events whose titles have a period, bleeding or spotting word (in English, such as "period", "menstruation" or "spotting") are used. Every other event is listed after reading, with the reason, and you can tick any of them to count it.</p>
<details id="rule"><summary>How event titles are matched</summary>${ruleText().map((p) => `<p>${esc(p)}</p>`).join("")}</details></div>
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

function reportHtml(r: ImportReport, m: CycleLog): string {
  const notUsed = seen.unmatched.reduce((a, u) => a + u.events, 0);
  const tickedEvents = seen.ticked.reduce((a, u) => a + u.events, 0);
  const plural = (n: number, one: string, many = `${one}s`) => `${num.format(n)} ${n === 1 ? one : many}`;
  // every title the rule leaves out, with the reason and a box to count it; ticked ones stay listed, ticked
  const choices = [...seen.ticked.map((u) => ({ ...u, on: true })), ...seen.unmatched.map((u) => ({ ...u, on: false }))].sort((a, b) => b.events - a.events || a.title.localeCompare(b.title));
  const ignored = choices.length ? `<h3>Not used: titles the rule does not match</h3>
<p class="note">Tick a title to count its events as bleeding days (amount not recorded), for example a period word in another language.</p>
<div class="tablewrap"><table class="skipped" id="ignored"><thead><tr><th>Count as bleeding</th><th>Event title</th><th class="n">Events</th><th>Why it was not used</th></tr></thead><tbody>${choices.map((u, i) => `<tr><td><input type="checkbox" id="tick-${i}" data-tick="${esc(u.title)}"${u.on ? " checked" : ""}></td><td data-label="Title"><label for="tick-${i}">${esc(u.title || "(no title)")}<span class="sr">: count as bleeding days</span></label></td><td class="n" data-label="Events">${num.format(u.events)}</td><td data-label="Why">${u.on ? "you ticked it: counted as bleeding days" : esc(u.reason)}</td></tr>`).join("")}</tbody></table></div>` : "";
  const skipped = r.skipped.length
    ? `<h3>Skipped, with the reason</h3><div class="tablewrap"><table class="skipped"><thead><tr><th>Event title</th><th>Why it was not used</th></tr></thead><tbody>${r.skipped.map((s) => `<tr><td>${esc(s.summary || "(no title)")}</td><td>${esc(s.reason)}</td></tr>`).join("")}</tbody></table></div>` : "";
  const merged = r.merged.length ? `<p class="note">On ${r.merged.length} day${r.merged.length > 1 ? "s" : ""} several events disagreed; the most specific was kept (${esc(r.merged.slice(0, 3).map((x) => `${x.date}: ${x.kept}`).join(", "))}${r.merged.length > 3 ? ", …" : ""}).</p>` : "";
  const states = new Map<string, number>();
  for (const e of m.bleeding ?? []) {
    const k = typeof e.value === "string" ? e.value : (e.value.text ?? ("coding" in e.value ? e.value.coding[0].display ?? e.value.coding[0].code : "other"));
    states.set(k, (states.get(k) ?? 0) + 1);
  }
  return `<h2>2. What was found</h2>
<ul class="dense">
<li>${plural(r.events, "event")} in ${esc(fileLabel)}.</li>
<li><b>${plural(r.matchedEvents, "event")} used</b>${tickedEvents ? ` (${num.format(tickedEvents)} of them because you ticked their title)` : ""}, covering <b>${plural(r.bleedingDays, "bleeding day")}</b>${states.size ? ` (${[...states].map(([k, n]) => `${esc(k)} ${n}`).join(", ")})` : ""}.</li>
${r.outsideWindow ? `<li>${plural(r.outsideWindow, "day")} ${r.outsideWindow === 1 ? "falls" : "fall"} outside the window chosen below and ${r.outsideWindow === 1 ? "is" : "are"} left out.</li>` : ""}
<li>${plural(r.skipped.length, "event")} skipped with a reason${r.skipped.length ? " (listed below)" : ""}; ${plural(notUsed, "event")} not used because the title does not match${notUsed ? " (listed below)" : ""}.</li>
</ul>
${skipped}${ignored}${merged}
<p class="note">A calendar holds only the days something was entered. The record says nothing about the other days: they are "not recorded", not "no bleeding".</p>`;
}

function settingsHtml(m: CycleLog): string {
  const sp = win ? { start: win.start, end: addDays(win.start, win.days - 1), days: win.days } : datedSpan(m);
  if (!sp) return "";
  return `<h2>3. The window</h2>
<div class="window-row"><label>First day <input type="date" id="start" value="${sp.start}"></label><label>Last day <input type="date" id="end" value="${sp.end}"></label></div>
<p class="note">${num.format(sp.days)} days. A record covers at most ${num.format(MAX_DAYS)} days.</p>
<p class="actions"><button type="button" class="primary" id="make">Make the record and its card</button></p>`;
}

let current: { model: CycleLog; report: ImportReport } | null = null;

function run() {
  if (!text) return;
  if (!looksLikeCalendar(text)) {
    current = null;
    document.getElementById("report")!.innerHTML = `<h2>2. What was found</h2><p class="error" role="alert" id="not-calendar"><b>This is not a calendar file.</b> ${esc(fileLabel.charAt(0).toUpperCase() + fileLabel.slice(1))} has no BEGIN:VCALENDAR line, which every calendar export (.ics) has. Export the calendar from your calendar app as an .ics file and choose that file.</p>`;
    document.getElementById("settings")!.innerHTML = "";
    document.getElementById("result")!.innerHTML = "";
    return;
  }
  try {
    const w = watchingMatcher(ticked);
    current = importIcs(text, { ...(winChosen && win ? { window: win } : {}), match: w.match });
    seen = { unmatched: unmatchedTitles(current.report), ticked: w.ticked() };
  } catch (e) {
    document.getElementById("report")!.innerHTML = `<h2>2. What was found</h2><p class="error" role="alert">This does not read as an iCalendar file: ${esc((e as Error).message)}</p>`;
    document.getElementById("settings")!.innerHTML = "";
    return;
  }
  const { model, report } = current;
  const sp = datedSpan(model);
  if (!winChosen) win = sp ? { start: sp.start, days: sp.days } : null;
  document.getElementById("report")!.innerHTML = reportHtml(report, model);
  document.getElementById("settings")!.innerHTML = report.bleedingDays || report.matchedEvents ? settingsHtml(model)
    : `<p class="notice">${report.events ? "No event title matched the rule, so there is no record to make yet. If a title above is about your periods, tick it." : "The calendar has no events, so there is no record to make."}</p>`;
  document.getElementById("result")!.innerHTML = "";
}

async function make() {
  if (!current) return;
  const model: CycleLog = current.model;
  const out = document.getElementById("result")!;
  const enc = await encodeModelJson(mod.codec, JSON.stringify(model));
  if (enc.status !== 0) {
    out.innerHTML = `<h2>4. The record</h2><p class="error" role="alert">The codec could not make a card from this record (${esc(enc.statusName)}): ${esc(enc.text)}</p>`;
    return;
  }
  const card = pack({ codec: { sha256: CODEC_SHA256 }, input: enc.bytes });
  const digits = bytesToDigits(card);
  const root = new URL("../../../", location.href).href.replace(/#.*$/, "");
  let qr = null;
  try { qr = encodeQr([{ mode: "byte", data: `${root}#${SCHEME}` }, { mode: "numeric", data: digits }], { ecLevel: "L" }); } catch { /* too large for a QR code */ }
  out.innerHTML = `<h2>4. The record</h2><div class="result">
<p class="big">A card of <b id="card-bytes">${num.format(card.length)}</b> bytes${qr ? `, a Version ${qr.version} QR code` : ", too large for any QR code"}.</p>
<p class="actions"><a class="button primary" id="open" href="../../../view/#${SCHEME}${digits}">Open the record in the viewer</a></p>
${qr ? `<div class="qr" role="img" aria-label="QR code for the imported record, Version ${qr.version}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` : ""}
<p class="note">The viewer opens the record from this card on this device and shows its QR code, its FHIR Bundle and a link to copy. Nothing has been stored or sent.</p>
${shareHtml("copy-link", toLinkText(card, root + "#"), `${root}#${SCHEME}`.length + digits.length)}</div>`;
  // the shared picture's caption: the record's dates and how to open it (an imported record has no name);
  // its file name: the record's window in ISO dates (bindShare's fifth argument)
  const sp = datedSpan(model);
  const cap = sp ? `Cycle record, ${fmtRange(sp.start, sp.end)}` : "Cycle record";
  const file = sp ? `cycle-record-${sp.start}_${sp.end}-qr.png` : "cycle-record-qr.png";
  await bindShare(out, "copy-link", qr, [cap, "Open with a phone camera"], file);
  document.body.dataset.ready = String(Number(document.body.dataset.ready ?? 0) + 1);
}

function load(t: string, label: string) {
  text = t;
  fileLabel = label;
  win = null; winChosen = false; ticked = new Set();
  run();
  document.getElementById("report")!.scrollIntoView({ block: "start" });
}

async function boot() {
  const missing = missingFeatures();
  if (missing) { app.innerHTML = `<div class="pagehead"><h1>Import a calendar</h1></div><p class="error" role="alert">${esc(missing)}</p>`; return; }
  app.innerHTML = intro();
  mod = await loadCodec();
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
    load(CALENDAR_YEAR_ICS, "the sample calendar");
    win = { start: "2026-01-01", days: 365 }; winChosen = true;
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
      if (s && en && en >= s) { win = { start: s, days: Math.min(MAX_DAYS, dayDiff(s, en) + 1) }; winChosen = true; run(); }
    }
    if (t.dataset.tick != null) {
      const title = t.dataset.tick;
      if (t.checked) ticked.add(title); else ticked.delete(title);
      run();
      // the list is drawn again: keep the focus on the same box
      [...document.querySelectorAll<HTMLInputElement>("[data-tick]")].find((x) => x.dataset.tick === title)?.focus();
      return;
    }
  });
  app.addEventListener("click", (e) => { if ((e.target as HTMLElement).id === "make") void make(); });
  if (location.hash === "#sample") document.getElementById("sample")!.click();
  document.body.dataset.ready = "0";
}

boot().catch((e) => {
  console.error(e);
  app.insertAdjacentHTML("beforeend", `<p class="error" role="alert">This page could not start: ${esc((e as Error).message)}</p>`);
});
