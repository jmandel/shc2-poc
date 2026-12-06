#!/usr/bin/env bun
/**
 * Drives headless Chromium over the built lab and explainer, served as on the site
 * (bun site/build.ts, then serve.ts: / home, view/, codecs/cycle-log/lab/, codecs/cycle-log/explain/).
 *
 *   bun site/shared/scripts/verify.ts <base URL, e.g. http://localhost:8931/> <output dir>
 *
 * Checks: every persona on both pages at 390 px / 16 px and 320 px / 24 px with no console errors
 * and no horizontal overflow; every lab control, with the displayed card size equal to an
 * independent encode here in Bun; the lab's QR scanned with zbarimg and opened in the viewer; the
 * explainer's totals and symbol count against the trace computed here. Writes screenshots.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, type Page } from "./cdp.ts";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { normalize } from "../../../codecs/cycle-log/model.ts";
import { compile, traceInput } from "../codec.ts";
import { editModel, FULL_RESOLUTION, spans, type LabSettings, type ToggleId } from "../model-edit.ts";
import { fmtBits, parseTrace, reconcile } from "../trace.ts";
import { prefixFor, qrFor } from "../qrfit.ts";
import { pack } from "../../../src/card.ts";
import { encodeCodec, sha256 } from "../../../src/host.ts";
import { bytesToDigits } from "../../../src/transport.ts";

const [base, out] = process.argv.slice(2) as [string, string];
if (!base || !out) { console.error("usage: verify.ts <base URL> <output dir>"); process.exit(2); }
await Bun.$`mkdir -p ${out}`;
const overall = setTimeout(() => { console.error("OVERALL TIMEOUT"); process.exit(3); }, 8 * 60_000);

const CYCLE_LOG_WASM = new Uint8Array(readFileSync(join(import.meta.dir, "../../../codecs/cycle-log/cycle-log.wasm")));
const CYCLE_LOG_TOOLS_WASM = new Uint8Array(readFileSync(join(import.meta.dir, "../../../codecs/cycle-log/cycle-log-tools.wasm")));
const CYCLE_LOG_SHA256 = await sha256(CYCLE_LOG_WASM);
const mod = await compile(CYCLE_LOG_WASM), tools = await compile(CYCLE_LOG_TOOLS_WASM);
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };

async function independent(persona: string, s: LabSettings) {
  const m = editModel(normalize(SAMPLES.find((x) => x.name === persona)!.model), s);
  const e = await encodeCodec(mod, m);
  return { input: e.bytes, card: pack({ codec: { sha256: CYCLE_LOG_SHA256 }, input: e.bytes }) };
}

const page = await launch(out);
const p = page as Page & { requests: string[] };
const SIZES = [{ w: 390, f: 16 }, { w: 320, f: 24 }];

async function layoutProblems(): Promise<string> {
  return p.ev(`(() => {
    const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('main *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || el.closest('details:not([open]) > :not(summary)')) continue;
      if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' ) bad.push((el.id || el.className || el.tagName) + ' ' + el.scrollWidth + '>' + el.clientWidth);
      const r = el.getBoundingClientRect();
      if (r.width && r.right > innerWidth + 1) bad.push('past right edge: ' + (el.id || el.className || el.tagName) + ' ' + Math.round(r.right));
    }
    return (doc > 0 ? 'document overflow ' + doc + '; ' : '') + [...new Set(bad)].slice(0, 6).join('; ');
  })()`);
}

async function waitReady(prev?: string) {
  await p.waitFor(`document.body.dataset.ready && document.body.dataset.ready !== ${JSON.stringify(prev ?? "")}`, 20000);
}

/* ---- 1. every persona, both pages, both sizes ---- */
for (const { w, f } of SIZES) {
  await p.viewport(w, f);
  for (const s of SAMPLES) {
    for (const pg of ["lab", "explain"]) {
      p.logs.length = 0;
      p.requests.length = 0;
      await p.goto("about:blank");
      await p.goto(`${base}${pg}/#p=${s.name}`, "document.body.dataset.ready", 20000);
      await Bun.sleep(pg === "explain" ? 400 : 200);
      const problems = await layoutProblems();
      const foreign = p.requests.filter((u) => !u.startsWith("data:") && !new RegExp(`^/(?:codecs/cycle-log/)?(${pg}/(index\\.html|app\\.js|style\\.css)?|common\\.css|fonts/[\\w-]+\\.woff2)$`).test(new URL(u).pathname));
      check(`${pg} ${s.name} at ${w}px/${f}px`, p.logs.length === 0 && !problems && foreign.length === 0, [p.logs.join(" | "), problems, foreign.join(" ")].filter(Boolean).join(" ; "));
      if (["power-tracker", "copper-iud", "wellness-diary"].includes(s.name) || w === 320 && s.name === "own-vocabulary") await p.shot(`${out}/${pg}-${s.name}-${w}.png`, { full: true });
    }
  }
}

/* ---- 2. lab controls ---- */
await p.viewport(390, 16);
await p.goto("about:blank");
await p.goto(`${base}codecs/cycle-log/lab/#p=power-tracker`, "document.body.dataset.ready", 20000);
const ready = () => p.ev<string>("document.body.dataset.ready");
const shown = async () => Number((await p.ev<string>("document.getElementById('card-bytes').textContent")).replace(/,/g, ""));

const settings: LabSettings & { form: "viewer" | "bare" } = { spanDays: 365, off: [], resolution: { ...FULL_RESOLUTION }, form: "viewer" };
async function act(label: string, js: string, update: () => void, persona = "power-tracker") {
  const before = await ready();
  await p.ev(js);
  update();
  await waitReady(before);
  await Bun.sleep(50);
  const ind = await independent(persona, settings);
  const disp = await shown();
  const qr = qrFor(ind.card, settings.form);
  const fit = await p.ev<string>("document.getElementById('qr-fit').textContent");
  const rt = await p.ev<string>("document.getElementById('roundtrip')?.textContent ?? ''");
  check(`lab ${label}`, disp === ind.card.length && fit.includes(`Version ${qr?.version},`) && rt.includes("byte for byte"), `shown ${disp} B, independent ${ind.card.length} B, QR ${qr?.version}; ${fit.slice(0, 60)}`);
  return ind;
}
const click = (sel: string) => `document.querySelector(${JSON.stringify(sel)}).click()`;
const choose = (id: string, v: string) => `(() => { const s = document.getElementById(${JSON.stringify(id)}); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
const pt = SAMPLES.find((x) => x.name === "power-tracker")!.model;
const span = (key: string) => spans(pt).find((s) => s.key === key)!.days;

const record: Record<string, number> = {};
let ind = await independent("power-tracker", settings);
check("lab power-tracker unedited", (await shown()) === ind.card.length, `${await shown()} B`);
record["power-tracker, unedited, viewer link"] = ind.card.length;
for (const key of ["1m", "3m", "6m", "9m"]) await act(`span ${key}`, click(`input[name=span][value="${key}"]`), () => (settings.spanDays = span(key)));
await act("span all", click(`input[name=span][value="all"]`), () => (settings.spanDays = 365));
const toggles = await p.ev<string[]>("[...document.querySelectorAll('input[name=cat]:not(:disabled)')].map(i => i.value)");
for (const t of toggles) await act(`category ${t} off`, click(`input[name=cat][value="${t}"]`), () => settings.off.push(t as ToggleId));
for (const t of [...toggles].reverse()) await act(`category ${t} on`, click(`input[name=cat][value="${t}"]`), () => (settings.off = settings.off.filter((x) => x !== t)));
await act("sleep 5", choose("sleep", "5"), () => (settings.resolution!.sleepStep = 5));
for (const v of ["5", "10"] as const) await act(`temperature ${v}`, choose("temp", v), () => (settings.resolution!.bbtStep = Number(v) as 5));
record["power-tracker, sleep 5, temp 0.1"] = (await shown());
await act("bare QR form", click(`input[name=form][value="bare"]`), () => (settings.form = "bare"));
await act("combination: 6 months, no BBT, no sleep", `${click('input[name=span][value="6m"]')}; ${click('input[name=cat][value="bbt"]')}; ${click('input[name=cat][value="sleep"]')}`, () => { settings.spanDays = span("6m"); settings.off = ["bbt", "sleep"]; });
record["power-tracker, 6 months, no BBT, no sleep, coarse, bare"] = await shown();
await p.shot(`${out}/lab-power-tracker-edited-390.png`, { full: true });

/* QR scan of an edited card (bare form) */
async function scan(tag: string, expected: string) {
  await p.ev("document.getElementById('qr').scrollIntoView()");
  await p.shot(`${out}/qr-${tag}.png`, { selector: "#qr svg", scale: 3 });
  const z = Bun.spawnSync(["zbarimg", "-Sdisable", "-Sqrcode.enable", "--raw", "-q", `${out}/qr-${tag}.png`]);
  const text = z.stdout.toString().trim();
  check(`lab QR scans (${tag})`, text === expected, `${text.length} chars scanned, expected ${expected.length}`);
  return text;
}
const editedCard = (await independent("power-tracker", settings)).card;
const scannedBare = await scan("bare-edited", prefixFor("bare") + bytesToDigits(editedCard));

/* reset to persona, viewer form, scan, open in the viewer, compare with the sample page */
await act("persona select copper-iud", choose("persona", "copper-iud"), () => { settings.spanDays = 365; settings.off = []; settings.resolution = { ...FULL_RESOLUTION }; }, "copper-iud");
await act("viewer QR form", click(`input[name=form][value="viewer"]`), () => (settings.form = "viewer"), "copper-iud");
const copper = (await independent("copper-iud", settings)).card;
record["copper-iud, unedited, viewer link"] = copper.length;
const scanned = await scan("copper-viewer", prefixFor("viewer") + bytesToDigits(copper));
const link = await p.ev<string>("document.getElementById('open-viewer').getAttribute('href')");
check("lab viewer link carries the same digits as the QR", link === "../view/#" + scanned.slice(scanned.indexOf("shc2:/")));

async function viewerText(url: string) {
  await p.goto("about:blank");
  await p.goto(url);
  await p.waitFor("document.querySelector('#app') && !/Loading/.test(document.querySelector('#app').innerText) && document.querySelector('#app').innerText.length > 200", 20000);
  await Bun.sleep(300);
  return p.ev<string>("document.querySelector('#app').innerText");
}
const strip = (s: string) => s.replace(/Source:.*\n/g, "").replace(/synthetic sample.*|(QR )?card of [\d,]+ bytes.*|a [\d,]+-byte card.*/g, "").slice(0, 3000);
const fromScan = await viewerText(`${base}#${scanned.slice(scanned.indexOf("shc2:/"))}`);
const fromSample = await viewerText(`${base}#sample=copper-iud`);
check("scanned viewer QR opens the same record in the viewer", strip(fromScan) === strip(fromSample) && !/could not|error/i.test(fromScan.slice(0, 400)), fromScan.split("\n").slice(0, 3).join(" | ").slice(0, 200));
const fromBare = await viewerText(`${base}#${scannedBare}`);
check("scanned bare QR (edited power tracker) opens in the viewer", !/could not|not a /i.test(fromBare.slice(0, 600)) && fromBare.includes(String(editedCard.length)), fromBare.split("\n").slice(0, 3).join(" | ").slice(0, 200));

/* refusal path: shc_encode refuses nothing the lab can produce; checked here through the page's own host */

/* ---- 3. explainer numbers ---- */
for (const s of SAMPLES) {
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/explain/#p=${s.name}`, "document.body.dataset.ready", 20000);
  const e = await encodeCodec(mod, s.model);
  const t = parseTrace((await traceInput(tools, e.bytes)).text);
  const rec = reconcile(t, e.bytes.length, 33);
  const recText = await p.ev<string>("document.getElementById('reconcile').textContent");
  const allText = await p.ev<string>("document.querySelector('#all summary').textContent");
  const catSum = await p.ev<number>("[...document.querySelectorAll('details.cat[data-cat] > summary .v')].reduce((a, el) => a + parseFloat(el.textContent.replace(/,/g, '')), 0)");
  const fmt = (n: number) => n.toLocaleString("en-US");
  const okRec = rec.ok && recText.includes(`${fmt(rec.cardBytes)} bytes`) && recText.includes(`${fmt(t.symbols.length)} symbols`) && recText.includes(fmtBits(rec.symbolBits256));
  check(`explain ${s.name}: totals and symbol count`, okRec && allText.includes(`All ${fmt(t.symbols.length)} symbols`) && Math.abs(catSum + (t.terminationBits256 / 2048) + 33 + rec.checkBytes - rec.cardBytes) < 0.05 * 21,
    `card ${rec.cardBytes} B, ${t.symbols.length} symbols, shown category sum ${catSum.toFixed(1)} B + termination ${(t.terminationBits256 / 2048).toFixed(1)} + 33 + ${rec.checkBytes}`);
}

/* explainer interactions */
await p.goto("about:blank");
await p.goto(`${base}codecs/cycle-log/explain/#p=power-tracker`, "document.body.dataset.ready", 20000);
await p.ev("document.querySelector('details.cat[data-cat=bbt]').open = true");
await Bun.sleep(200);
const bbtRows = await p.ev<number>("document.querySelectorAll('details.cat[data-cat=bbt] ol.syms li').length");
const bbtCount = parseTrace((await traceInput(tools, (await encodeCodec(mod, SAMPLES[0]!.model)).bytes)).text).symbols.filter((x) => x.cat === "bbt").length;
check("explain: category drill-down lists every symbol", bbtRows === bbtCount, `${bbtRows} rows, trace ${bbtCount}`);
await p.ev("document.querySelector('ul.moments button[data-day]').click()");
const dayShown = await p.ev<string>("document.getElementById('daynum').value");
await p.ev(click("#next"));
const dayNext = await p.ev<string>("document.getElementById('daynum').value");
check("explain: moment button and next day", Number(dayNext) === Number(dayShown) + 1, `${dayShown} → ${dayNext}`);
await p.ev("document.getElementById('all').open = true");
await Bun.sleep(150);
await p.ev(click("#more"));
await Bun.sleep(150);
check("explain: all-symbols list pages", (await p.ev<number>("document.querySelectorAll('#all-list li:not(.sep)').length")) === 500);
await p.shot(`${out}/explain-power-tracker-open-390.png`, { full: true });

/* ---- 4. graceful failure without WebAssembly or CompressionStream ---- */
const hide = await p.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete globalThis.WebAssembly; delete globalThis.CompressionStream;" });
for (const pg of ["lab", "explain"]) {
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}${pg}/`);
  await p.waitFor("document.querySelector('[role=alert]')", 10000);
  const msg = await p.ev<string>("document.querySelector('[role=alert]').textContent");
  check(`${pg} without WebAssembly and CompressionStream says so in one line`, /needs WebAssembly, CompressionStream/.test(msg) && p.logs.length === 0, msg);
}
await p.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: hide.identifier });

console.log("\nNumbers a visitor sees:", JSON.stringify(record, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
clearTimeout(overall);
p.close();
process.exit(failed.length ? 1 : 0);
