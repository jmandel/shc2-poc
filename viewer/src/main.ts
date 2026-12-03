/** main.ts — boot: loadBundle() -> transformBundle() -> analyse() -> render. */
import { analyse, type Analysis } from "./derive.ts";
import { lastCard, loadBundle, NoSource, SAMPLE_CARDS, SAMPLE_LIST, sourceFromLocation, type Source } from "./load.ts";
import { encodeQr, qrToSvg } from "../../src/qr.ts";
import { SCHEME } from "../../src/transport.ts";
import { dayDetail, esc, renderRecord, type Chart } from "./render.ts";
import { transformBundle, type ViewModel } from "./transform.ts";

const app = document.getElementById("app")!;
const panel = document.getElementById("day")!;
let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;

function sampleNav(active?: string): string {
  const links = SAMPLE_LIST.map((s) => s.name === active ? `<li><b>${esc(s.name)}</b></li>` : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`).join("");
  return `<nav class="samples" aria-label="Samples"><h2>Synthetic samples</h2><ul class="inline">${links}</ul></nav>`;
}

const count = new Intl.NumberFormat("en-US");

/** The record as a single QR code whose text is a link back to this page with the card in the fragment. */
function cardSection(digits: string, cardBytes: number, bundleBytes: number, fromCard: boolean): string {
  const viewer = location.origin + location.pathname + "#";
  let qr;
  try { qr = encodeQr([{ mode: "byte", data: viewer + SCHEME }, { mode: "numeric", data: digits }], { ecLevel: "L" }); } catch { qr = null; }
  const ratio = Math.round(bundleBytes / cardBytes);
  const size = `${count.format(cardBytes)} bytes as a card; ${count.format(bundleBytes)} bytes as FHIR JSON (${count.format(ratio)} times larger).`;
  if (!qr) return `<section class="cardqr"><h2>This record as a QR code</h2><p>${size} With this page's address in front, it is too large for any QR code.</p></section>`;
  const zone = qr.version <= 22 ? "within the size SMART Health Cards 1.x uses" : qr.version <= 25 ? "a little denser than SMART Health Cards 1.x allows; comfortable on a phone screen" : qr.version <= 30 ? "dense; read from a phone screen in an emulator test, not yet tried on a physical phone" : "very dense; beyond what has been tested for live scanning";
  const open = fromCard ? "" : `<p><a href="#${SCHEME}${digits}">Open this record from its card</a>: the page decodes the ${count.format(cardBytes)} bytes with a WebAssembly codec and shows the result.</p>`;
  return `<section class="cardqr"><h2>This record as a QR code</h2><p>${size}</p>` +
    `<div class="qr" role="img" aria-label="QR code holding this record">${qrToSvg(qr, { border: 4 })}</div>` +
    `<p>QR Version ${qr.version}, ${qr.size} modules a side, error correction level L: ${zone}. The code is a link to this page followed by ${count.format(digits.length)} digits. A phone camera opens the page, which decodes the record on the device; the digits are never sent to a server.</p>${open}</section>`;
}

function openForm(): string {
  return `<section id="open"><h2>Open a Bundle</h2>
<p>Paste a FHIR Bundle (JSON), or drop a .json file anywhere on this page. It is read in this browser only.</p>
<textarea id="paste" rows="5" spellcheck="false" aria-label="Bundle JSON"></textarea>
<p><button type="button" id="show">Show</button></p></section>`;
}

function drawCharts() {
  if (!current) return;
  const fontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  for (const c of current.charts) {
    const el = app.querySelector<HTMLElement>(`[data-chart="${c.id}"]`);
    if (!el) continue;
    const w = Math.floor(el.clientWidth);
    if (w <= 0) continue; // inside a closed <details>; drawn when opened
    if (el.dataset.w === String(w)) continue;
    el.dataset.w = String(w);
    el.innerHTML = c.draw(w, fontPx);
  }
}

function showError(msg: string) {
  app.innerHTML = `<header class="top"><h1>Menstrual cycle record</h1></header><p class="error" role="alert">${esc(msg)}</p>${openForm()}${sampleNav()}`;
}

async function show(source: Source) {
  panel.hidden = true;
  let bundle: any;
  try {
    bundle = await loadBundle(source);
  } catch (e) {
    current = null;
    if (e instanceof NoSource) {
      app.innerHTML = `<header class="top"><h1>Menstrual cycle record</h1><p class="meta">Shows a FHIR Bundle of menstrual-cycle tracking for a clinician.</p><p class="meta">Proof of concept for the QR form of SMART Health Cards vNext: a year of tracking in one QR code, expanded to FHIR on this device. All samples are synthetic. Each sample page shows the record as a QR code and can reopen it from that code. <a href="https://github.com/jmandel/shc2-poc">Source and design notes</a>.</p></header>${sampleNav()}${openForm()}`;
    } else showError((e as Error).message);
    return;
  }
  try {
    const vm = transformBundle(bundle);
    const a = analyse(vm);
    const title = (SAMPLE_LIST.find((s) => s.name === source.name)?.title ?? "").replace(/^\(\w\)\s*/, "");
    const label = source.kind === "sample" ? `synthetic sample "${source.name}"${title ? `: ${title}` : ""}`
      : source.kind === "shc2" && lastCard ? `a ${count.format(lastCard.cardBytes)}-byte card, decoded on this device by codec ${lastCard.codecId} (${lastCard.codecName}) in ${lastCard.milliseconds.toFixed(0)} ms`
      : "pasted or dropped Bundle";
    const { html, charts } = renderRecord(vm, a, label);
    current = { vm, a, charts };
    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const card = sampleCard ? cardSection(sampleCard.digits, sampleCard.cardBytes, sampleCard.bundleBytes, false)
      : source.kind === "shc2" && lastCard ? cardSection(source.digits, lastCard.cardBytes, lastCard.bundleBytes, true) : "";
    app.innerHTML = html + card + sampleNav(source.kind === "sample" ? source.name : undefined) + openForm();
    window.scrollTo(0, 0);
    drawCharts();
  } catch (e) {
    current = null;
    console.error(e);
    showError(`Could not display this Bundle: ${(e as Error).message}`);
  }
}

/* events */
window.addEventListener("hashchange", () => show(sourceFromLocation(location)));
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(drawCharts, 120); });
document.addEventListener("toggle", () => drawCharts(), true);
document.addEventListener("click", (ev) => {
  const t = ev.target as Element;
  if (t.closest("[data-close]")) { panel.hidden = true; return; }
  if (t.closest("#show")) {
    const text = (document.getElementById("paste") as HTMLTextAreaElement).value;
    history.replaceState(null, "", location.pathname + location.search);
    show({ kind: "json", text });
    return;
  }
  const hit = t.closest("[data-i]");
  if (hit && current && !hit.closest("#day")) {
    panel.innerHTML = dayDetail(current.vm, current.a, +hit.getAttribute("data-i")!);
    panel.hidden = false;
  }
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") panel.hidden = true; });
document.addEventListener("dragover", (ev) => ev.preventDefault());
document.addEventListener("drop", async (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer?.files?.[0];
  const text = f ? await f.text() : ev.dataTransfer?.getData("text/plain");
  if (text) { history.replaceState(null, "", location.pathname + location.search); show({ kind: "json", text }); }
});

show(sourceFromLocation(location));
