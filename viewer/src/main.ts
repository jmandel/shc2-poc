/** main.ts — boot: loadBundle() -> transformBundle() -> analyse() -> render. */
import { analyse, type Analysis } from "./derive.ts";
import { loadBundle, NoSource, SAMPLE_LIST, sourceFromLocation, type Source } from "./load.ts";
import { dayDetail, esc, renderRecord, type Chart } from "./render.ts";
import { transformBundle, type ViewModel } from "./transform.ts";

const app = document.getElementById("app")!;
const panel = document.getElementById("day")!;
let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;

function sampleNav(active?: string): string {
  const links = SAMPLE_LIST.map((s) => s.name === active ? `<li><b>${esc(s.name)}</b></li>` : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`).join("");
  return `<nav class="samples" aria-label="Samples"><h2>Synthetic samples</h2><ul class="inline">${links}</ul></nav>`;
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
      app.innerHTML = `<header class="top"><h1>Menstrual cycle record</h1><p class="meta">Shows a FHIR Bundle of menstrual-cycle tracking for a clinician.</p><p class="meta">Proof of concept for the QR form of SMART Health Cards vNext: a year of tracking in one QR code, expanded to FHIR on this device. All samples are synthetic. Opening a scanned <code>shc2:/</code> code here is not wired up yet. <a href="https://github.com/jmandel/shc2-poc">Source and design notes</a>.</p></header>${sampleNav()}${openForm()}`;
    } else showError((e as Error).message);
    return;
  }
  try {
    const vm = transformBundle(bundle);
    const a = analyse(vm);
    const title = (SAMPLE_LIST.find((s) => s.name === source.name)?.title ?? "").replace(/^\(\w\)\s*/, "");
    const label = source.kind === "sample" ? `synthetic sample "${source.name}"${title ? `: ${title}` : ""}` : "pasted or dropped Bundle";
    const { html, charts } = renderRecord(vm, a, label);
    current = { vm, a, charts };
    app.innerHTML = html + sampleNav(source.kind === "sample" ? source.name : undefined) + openForm();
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
