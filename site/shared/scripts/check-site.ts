#!/usr/bin/env bun
/**
 * Checks the whole built site (bun site/build.ts first), served at origin root `/` (https://lab.smarthealth.cards/):
 *
 *   bun site/shared/scripts/check-site.ts <output dir> [sizes, default 390x16,320x24,1280x16] [--no-shots]
 *
 * 1. Links: every internal href and src in every built HTML page resolves to a file, and every
 *    fragment to an id on that page (fragments on the viewer, lab, explainer and scan test are their
 *    own routes and are not ids). Links the pages draw with script are checked the same way in the
 *    browser.
 * 2. Every page at every size in headless Chromium: no console errors, no failed or off-origin
 *    requests, no horizontal overflow and nothing past the right edge outside a scrolling box.
 *    Full-page screenshots go to the output directory.
 * 3. The root with "#sample=…" or "#shc2:/…" lands in the viewer with the record shown.
 * 4. The QR code on a viewer sample page scans (zbarimg) to a link that opens the same record.
 * 5. "Open the FHIR Bundle (JSON)" and "Download" give exactly the Bundle on the page, in the
 *    viewer (sample and card), the lab and the explainer, also when the new tab is blocked.
 * 6. The developer example runs and makes the same card as the codec does here.
 * 7. The calendar import: the sample calendar makes the card the codec makes
 *    here from importIcs, and the viewer opens it.
 * 8. The link form (shc2:/b/…): it opens the same record as the digits, from the root and pasted;
 *    "Copy link" copies exactly that link in the viewer and the lab; malformed link text says why.
 * 9. The day panel: 60 steps on three records at each size keep its box and the page still, from
 *    the first pinned day on; on narrow screens it is a one-line bar until a day is chosen, the
 *    Share button is visible and tappable with it, and Close returns to the bar.
 * 10. Send this record: with navigator.share / canShare stubbed, the payload of each option, the
 *    fallbacks without file sharing and without share, AbortError and other errors; the shared PNG
 *    scans with zbarimg as shared, after JPEG quality 60 and after a downscale to 1024 px.
 * 11. The fit page: every starting point is read; a blocking variant unblocks when its group is allowed;
 *    the rule table: the default is the planner's plan for five samples; switching and reordering rows;
 *    a rule with nothing left to do; only allowed steps; an unreachable target.
 * 12. Alignment (align-check.js) on every main page at 360, 390 and 412 px with text at 1.0 and 1.3,
 *    and at 1280; option cards of equal width; the bleeding grid's states each with their own look.
 * 13. The fit page with the CPU slowed six times: the card shows at once, no stale busy bar.
 * 14. The usability review's findings: review-viewer.ts, review-fit-import.ts, review-site.ts.
 * Fails fast: 30 s per page, 40 min overall.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { launch } from "./cdp.ts";
import { serveSite, PREFIX } from "./serve.ts";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { datedSpan, normalize } from "../../../codecs/cycle-log/model.ts";
import { decodeCard, encodeModel, load } from "../../../codecs/cycle-log/codec-host.ts";
import { pack } from "../../../src/card.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../../src/transport.ts";
import { EXAMPLE_MODEL } from "../../developers.ts";
import { stringify, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { lift, REASONS } from "../../../codecs/cycle-log/lift/lift.ts";
import { plan as fitPlan } from "../../../codecs/cycle-log/lift/plan.ts";
import { allowed, type Step } from "../../../codecs/cycle-log/lift/steps.ts";
import { REASON_TEXT } from "../reasons.ts";
import { run as reviewViewer } from "./review-viewer.ts";
import { run as reviewFitImport } from "./review-fit-import.ts";
import { run as reviewSite } from "./review-site.ts";
import { VARIANTS } from "../../../codecs/cycle-log/lift/variants.ts";

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--") && !/^\d+x\d+/.test(a));
const sizes = (args.find((a) => /^\d+x\d+/.test(a)) ?? "390x16,320x24,1280x16").split(",").map((s) => s.split("x").map(Number) as [number, number]);
const shots = !args.includes("--no-shots");
if (!out) { console.error("usage: check-site.ts <output dir> [sizes] [--no-shots]"); process.exit(2); }
await Bun.$`mkdir -p ${out}`;
const overall = setTimeout(() => { console.error("OVERALL TIMEOUT"); process.exit(3); }, 60 * 60_000);

const dist = join(import.meta.dir, "../../dist");
if (!existsSync(join(dist, "index.html"))) { console.error("no site/dist: run bun site/build.ts first"); process.exit(2); }
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? ` — ${detail}` : detail ? ` (${detail})` : ""}`); };

/* ---------------- 1. links in the built HTML ---------------- */
const htmlFiles: string[] = [];
(function walk(dir: string) {
  for (const n of readdirSync(join(dist, dir))) {
    const rel = dir ? `${dir}/${n}` : n;
    if (statSync(join(dist, rel)).isDirectory()) walk(rel); else if (n.endsWith(".html")) htmlFiles.push(rel);
  }
})("");
/** Pages whose fragment is a route for their script, not an element id. */
const ROUTED = new Set(["view/index.html", "codecs/cycle-log/lab/index.html", "codecs/cycle-log/explain/index.html", "scan-test/index.html", "index.html"]);
const idsOf = new Map<string, Set<string>>();
const ids = (file: string) => {
  if (!idsOf.has(file)) idsOf.set(file, new Set([...readFileSync(join(dist, file), "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!)));
  return idsOf.get(file)!;
};
/** The problem with one link from a page (a site path such as "reference/design/index.html"), or null. */
function linkProblem(fromFile: string, href: string): string | null {
  if (/^(https?:|mailto:|data:|blob:|javascript:)/i.test(href)) return null;
  const decoded = href.replace(/&amp;/g, "&");
  const [pathPart, frag] = decoded.split("#") as [string, string | undefined];
  let target: string;
  if (pathPart === "") target = fromFile;
  else {
    const base = posix.dirname(fromFile);
    target = posix.normalize(posix.join(base === "." ? "" : base, pathPart.split("?")[0]!));
    if (target.startsWith("..")) return `leaves the site: ${href}`;
    target = target.replace(/\/$/, "");
    if (pathPart.endsWith("/") || target === ".") target = (target === "." ? "" : target + "/") + "index.html";
    if (!existsSync(join(dist, target)) || statSync(join(dist, target)).isDirectory()) return `no file for ${href}`;
  }
  if (frag && target.endsWith(".html") && !ROUTED.has(target) && !ids(target).has(decodeURIComponent(frag))) return `no id "${frag}" on ${target} (${href})`;
  if (frag && target === "index.html" && !/^(shc2:|sample=)/.test(frag) && !ids(target).has(frag)) return `no id "${frag}" on the home page`;
  return null;
}
let linkCount = 0;
const linkProblems: string[] = [];
for (const f of htmlFiles) {
  const html = readFileSync(join(dist, f), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<pre[\s\S]*?<\/pre>/g, "");
  for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
    if (m[0].includes("data-fhir-download") || m[1] === "#" && /data-fhir-download/.test(html)) continue;
    linkCount++;
    const p = linkProblem(f, m[1]!);
    if (p) linkProblems.push(`${f}: ${p}`);
  }
}
check(`links in the built pages (${linkCount} links, ${htmlFiles.length} pages)`, linkProblems.length === 0, linkProblems.slice(0, 12).join("; "));
check("the CodeSystem is at CodeSystem/cycle-log and CodeSystem/cycle-log.json", existsSync(join(dist, "CodeSystem/cycle-log")) && readFileSync(join(dist, "CodeSystem/cycle-log"), "utf8") === readFileSync(join(dist, "CodeSystem/cycle-log.json"), "utf8"));
const registry = JSON.parse(readFileSync(join(dist, "registry.json"), "utf8"));
const cycleLogId = (registry.codecs as { id: number; name: string }[]).find((c) => c.name === "cycle-log")!.id;
{
  const schemaText = readFileSync(join(import.meta.dir, "../../../codecs/cycle-log/model.schema.json"), "utf8");
  const id = JSON.parse(schemaText).$id as string;
  const served = join(dist, id.replace("https://lab.smarthealth.cards/", ""));
  let parses = false;
  try { parses = JSON.parse(readFileSync(served, "utf8")).$id === id; } catch { /* reported below */ }
  check("the input-model schema is published at its $id path and parses", parses, served.replace(dist, ""));
  check("model.d.ts is published, with a text copy", existsSync(join(dist, "codecs/cycle-log/model.d.ts")) && existsSync(join(dist, "codecs/cycle-log/model.d.ts.txt")));
}
{
  // the FHIR profiles and value sets: every canonical URL in the published index is served, with and without .json,
  // parses, and says it is where it is served
  const BASE_URL = "https://lab.smarthealth.cards/";
  const idx = JSON.parse(readFileSync(join(dist, "codecs/cycle-log/profiles/index.json"), "utf8"));
  const urls: string[] = [...idx.profiles.map((p: any) => p.url), ...idx.valueSets.map((v: any) => v.url)];
  const bad: string[] = [];
  for (const u of urls) for (const path of [u.slice(BASE_URL.length), u.slice(BASE_URL.length) + ".json"]) {
    try { const j = JSON.parse(readFileSync(join(dist, path), "utf8")); if (j.url !== u) bad.push(`${path}: url ${j.url}`); } catch (e) { bad.push(`${path}: ${(e as Error).message.slice(0, 60)}`); }
  }
  check(`every FHIR profile and value set in the published index (${urls.length}) is served at its canonical URL and with .json, parses, and names that URL`, urls.length > 40 && urls.every((u) => u.startsWith(BASE_URL)) && !bad.length, bad.slice(0, 5).join("; "));
  const pageHtml = readFileSync(join(dist, "codecs/cycle-log/profiles/index.html"), "utf8");
  const missing = idx.profiles.filter((p: any) => !pageHtml.includes(`id="p-${p.name.replace(/^cycle-log-/, "")}"`)).map((p: any) => p.name);
  check("the FHIR profiles page summarises every profile in the index and lists the residual rules", !missing.length && idx.residualRules.every((r: any) => pageHtml.includes(r.id)), missing.join(", "));
}
check("registry.json lists each module by id and by hash", registry.codecs.every((c: any) => existsSync(join(dist, c.module)) && existsSync(join(dist, c.moduleBySha256))));

/* ---------------- 2. every page at every size ---------------- */
const server = serveSite(0);
const base = `http://localhost:${server.port}${PREFIX}`;
const p = await launch(out);
const codec = await load();
const cards = new Map(SAMPLES.map((s) => {
  const e = encodeModel(codec, JSON.stringify(normalize(s.model)));
  const card = pack({ codec: { id: cycleLogId }, input: e.bytes });
  return [s.name, { digits: bytesToDigits(card), text: decodeCard(codec, e.bytes).text }];
}));

const READY = `(!location.pathname.endsWith('/fit/') || (document.body.dataset.ready && document.body.dataset.settled)) && (document.body.dataset.ready || document.querySelector('#summary, .error, #samples, [role=alert]') || !document.querySelector('#app') || (document.querySelector('#app') && !/Loading/.test(document.querySelector('#app').textContent) && document.querySelector('#app').textContent.length > 50))`;
const pages = [
  "", "view/", ...SAMPLES.map((x) => `view/#sample=${x.name}`), `view/#shc2:/${cards.get("minimal")!.digits}`, "codecs/", "codecs/cycle-log/", "codecs/cycle-log/import/", "codecs/cycle-log/import/#sample", "codecs/cycle-log/lab/", "codecs/cycle-log/explain/", "scan-test/",
  "developers/", "developers/example/", "codecs/cycle-log/fit/", "codecs/cycle-log/fit/#variant:entered-in-error%20rows",
  ...htmlFiles.filter((f) => /^(reference|codecs)\//.test(f)).map((f) => f.replace(/index\.html$/, "")),
];
const LAYOUT = `(() => {
  const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const scrolls = (el) => { for (let a = el.parentElement; a; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || getComputedStyle(el).position === 'fixed') continue;
    if (r.right > innerWidth + 1 && !scrolls(el)) bad.push((el.id || el.className?.baseVal || el.className || el.tagName) + ' ' + Math.round(r.right));
  }
  return (doc > 0 ? 'document overflow ' + doc + 'px; ' : '') + [...new Set(bad)].slice(0, 5).join('; ');
})()`;
const domLinks = new Set<string>();
for (const [w, f] of sizes) {
  await p.viewport(w, f);
  for (const pg of pages) {
    p.logs.length = 0; p.requests.length = 0; p.failures.length = 0;
    await p.goto("about:blank");
    await p.goto(base + pg);
    try { await p.waitFor(READY, 30000); } catch { /* reported below */ }
    await Bun.sleep(pg.startsWith("explain") || pg.startsWith("lab") ? 600 : 250);
    await p.ev("document.querySelectorAll('details:not(.menu)').forEach(d => d.open = true)");
    await Bun.sleep(150);
    const layout = await p.ev<string>(LAYOUT);
    const offOrigin = p.requests.filter((u) => !u.startsWith(base) && !u.startsWith("data:") && !u.startsWith("blob:") && u !== "about:blank");
    const tag = `${(pg.replace(/#shc2:\/\d+/, "#card").replace(/[^a-z0-9]+/gi, "_") || "home").replace(/_$/, "")}-${w}-${f}`;
    check(`${pg.replace(/shc2:\/\d+/, "shc2:/…") || "(home)"} at ${w}px/${f}px`, !p.logs.length && !p.failures.length && !offOrigin.length && !layout,
      [p.logs.join(" | "), p.failures.join(" | "), offOrigin.join(" "), layout].filter(Boolean).join(" ; "));
    if (w === sizes[sizes.length - 1]![0]) {
      const hrefs = await p.ev<string[]>("[...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))");
      const fromFile = (pg.split("#")[0] || "") + "index.html";
      for (const h of hrefs) if (!h.startsWith("blob:") && h !== "#") { const prob = linkProblem(fromFile.replace(/^\//, ""), h); if (prob) domLinks.add(`${pg}: ${prob}`); }
    }
    if (shots) await p.shot(`${out}/${tag}.png`, { full: true });
  }
}
check("links drawn by the pages' scripts", domLinks.size === 0, [...domLinks].slice(0, 10).join("; "));

/* ---------------- 3. the root forwards scanned links to the viewer ---------------- */
await p.viewport(390, 16);
for (const [label, frag] of [["sample", "#sample=copper-iud"], ["card", `#shc2:/${cards.get("copper-iud")!.digits}`]] as const) {
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(base + frag);
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  const where = await p.ev<string>("location.pathname + location.hash.slice(0, 24)");
  const who = await p.ev<string>("document.querySelector('.who')?.textContent ?? ''");
  check(`root with a ${label} fragment lands in the viewer with the record`, where.startsWith(`${PREFIX}view/${frag.slice(0, 10)}`) && /Sam Rivera/.test(who) && !p.logs.length, `${where} | ${who.slice(0, 40)} ${p.logs.join(" ")}`);
}

/* ---------------- 4. the viewer's QR scans to a link that opens the record ---------------- */
// the record itself: everything in .rec but the card section, sample list and open form after it
const recordText = async () => (await p.ev<string>("[...document.querySelector('.rec').children].filter((c) => !c.classList.contains('after')).map((c) => c.innerText).join('\\n')")).replace(/Source:.*\n/g, "").slice(0, 4000);
for (const name of ["minimal", "copper-iud"]) {
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=${name}`, "!!document.querySelector('#card .qr svg')", 30000);
  // the page's own SVG, rasterized here (a clipped screenshot of a part of a long page is not reliable)
  const svg = `${out}/viewer-qr-${name}.svg`, png = svg.replace(/\.svg$/, ".png");
  await Bun.write(svg, await p.ev<string>("new XMLSerializer().serializeToString(document.querySelector('#card .qr svg'))"));
  Bun.spawnSync(["magick", "-density", "300", svg, png]);
  const scanned = Bun.spawnSync(["zbarimg", "-Sdisable", "-Sqrcode.enable", "--raw", "-q", png]).stdout.toString().trim();
  const expected = `${base}#shc2:/${cards.get(name)!.digits}`;
  check(`viewer QR for ${name} scans to the root link with its card`, scanned === expected, `${scanned.length} characters, expected ${expected.length}`);
  const fromSample = await recordText();
  await p.goto("about:blank");
  if (scanned) await p.goto(scanned);
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  check(`the scanned ${name} link opens the same record`, (await recordText()) === fromSample);
}

/* ---------------- 5. the FHIR Bundle actions ---------------- */
const fetchText = (url: string) => p.ev<string>(`fetch(${JSON.stringify(url)}).then(r => r.text())`);
async function jsonActions(label: string, url: string, ready: string, expected: string, scope = "") {
  await p.goto("about:blank");
  await p.goto(url, ready, 30000);
  await Bun.sleep(200);
  const sel = `${scope} #fhir-json`.trim();
  const t0 = Date.now();
  await p.ev(`document.querySelector(${JSON.stringify(sel + " [data-fhir-open]")}).click()`);
  await p.waitFor(`document.querySelector(${JSON.stringify(sel)}).dataset.opened`, 20000);
  const ms = Date.now() - t0;
  const opened = await fetchText(await p.ev<string>(`document.querySelector(${JSON.stringify(sel)}).dataset.opened`));
  await p.ev(`(() => { const a = document.querySelector(${JSON.stringify(sel + " [data-fhir-download]")}); a.addEventListener('click', e => e.preventDefault(), { once: true }); a.click(); })()`);
  const dl = await p.ev<string>(`document.querySelector(${JSON.stringify(sel + " [data-fhir-download]")}).href`);
  const downloaded = await fetchText(dl);
  const file = await p.ev<string>(`document.querySelector(${JSON.stringify(sel + " [data-fhir-download]")}).getAttribute('download')`);
  const sizeLine = await p.ev<string>(`document.querySelector(${JSON.stringify(sel + " .size")}).textContent`);
  const n = JSON.parse(expected).entry.length;
  const okSize = sizeLine.includes(`${n.toLocaleString("en-US")} entries, ${new TextEncoder().encode(expected).length.toLocaleString("en-US")} bytes`);
  check(`${label}: the opened JSON is the Bundle, pretty-printed; the download is it byte for byte`,
    JSON.stringify(JSON.parse(opened)) === JSON.stringify(JSON.parse(expected)) && opened.includes('\n  "resourceType": "Bundle"') && downloaded === expected && okSize && /\.fhir\.json$/.test(file),
    `opened in ${ms} ms, ${opened.length} characters; download ${downloaded.length} = ${expected.length}; file ${file}; "${sizeLine}"`);
  return ms;
}
// The browser keeps window.open working in headless mode; a blocked tab is simulated by window.open returning null.
await p.viewport(390, 16);
const ptMs = await jsonActions("viewer, power-tracker sample (about 1 MB)", `${base}view/#sample=power-tracker`, "!!document.querySelector('#summary')", cards.get("power-tracker")!.text);
check("viewer: opening the 1 MB Bundle does not hold the page up", ptMs < 5000, `${ptMs} ms`);
await jsonActions("viewer, copper-iud opened from its card", `${base}view/#shc2:/${cards.get("copper-iud")!.digits}`, "!!document.querySelector('#summary')", cards.get("copper-iud")!.text);
await jsonActions("lab, power-tracker", `${base}codecs/cycle-log/lab/#p=power-tracker`, "document.body.dataset.ready && document.querySelector('#fhir-json')", cards.get("power-tracker")!.text);
await jsonActions("explainer, copper-iud", `${base}codecs/cycle-log/explain/#p=copper-iud`, "document.body.dataset.ready", cards.get("copper-iud")!.text);
{
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=pcos`, "!!document.querySelector('#summary')", 30000);
  await p.ev("window.open = () => null; document.querySelector('#fhir-json [data-fhir-open]').click()");
  await p.waitFor("document.querySelector('.fhirjson-view pre')?.textContent.length > 100", 10000).catch(() => {});
  const text = await p.ev<string>("document.querySelector('.fhirjson-view pre')?.textContent ?? ''");
  const open = await p.ev<boolean>("document.querySelector('.fhirjson-view')?.open ?? false");
  check("viewer: with the new tab blocked, the JSON opens on the page", open && text.length > 100 && JSON.stringify(JSON.parse(text)) === cards.get("pcos")!.text);
  if (shots) await p.shot(`${out}/viewer-json-in-page-390.png`, {});
}

/* ---------------- 6. the developer example ---------------- */
{
  const e = encodeModel(codec, JSON.stringify(EXAMPLE_MODEL));
  const digits = bytesToDigits(pack({ codec: { id: cycleLogId }, input: e.bytes }));
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}developers/example/`);
  await p.waitFor("document.body.dataset.ready", 20000).catch(() => {});
  const ex = await p.ev<any>("window.example ?? null");
  const entries = JSON.parse(decodeCard(codec, e.bytes).text).entry.length;
  check("developer example runs and makes the codec's card", !!ex && ex.digits === digits && ex.entries === entries && ex.firstEntry === "Patient" && !p.logs.length, JSON.stringify(ex)?.slice(0, 120) + " " + p.logs.join(" "));
}

/* ---------------- 6b. each example model, served, encodes to the card the site shows ---------------- */
{
  const bad: string[] = [];
  for (const sname of SAMPLES.map((x) => x.name)) {
    const text = await p.ev<string>(`fetch(${JSON.stringify(`${base}codecs/cycle-log/examples/${sname}.model.json`)}).then(r => r.ok ? r.text() : "")`).catch(() => "");
    const e = text ? encodeModel(codec, text) : null;
    const digits = e && e.status === 0 ? bytesToDigits(pack({ codec: { id: cycleLogId }, input: e.bytes })) : "";
    const shown = await p.ev<string>(`fetch(${JSON.stringify(`${base}codecs/cycle-log/examples/${sname}.card.txt`)}).then(r => r.ok ? r.text() : "")`);
    if (!digits || digits !== cards.get(sname)!.digits || shown.trim() !== `shc2:/${digits}`) bad.push(sname);
  }
  check("every example model is served and encodes to the card the site shows", bad.length === 0, bad.join(", "));
}

/* ---------------- 6c. the explainer's byte map ---------------- */
{
  await p.viewport(390, 16);
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/explain/#p=copper-iud`, "document.body.dataset.ready", 30000);
  const e = encodeModel(codec, JSON.stringify(normalize(SAMPLES.find((x) => x.name === "copper-iud")!.model)));
  const cells = await p.ev<number>("document.querySelectorAll('#bm-map .bm-b').length");
  await p.ev("document.querySelector('#bm-map .bm-b[data-o=\"0\"]').focus()");
  for (let k = 0; k < 5; k++) await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }).then(() => p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }));
  const read = await p.ev<string>("document.getElementById('bm-read').textContent");
  await p.ev("document.activeElement.click()");
  const panelText = await p.ev<string>("document.getElementById('bm-panel').hidden ? '' : document.getElementById('bm-panel').textContent");
  await p.ev("document.querySelector('.bm-key[data-cat=\"bleeding\"]').click()");
  const linked = await p.ev<boolean>("document.getElementById('bm-map').classList.contains('hl') && document.querySelector('details.cat[data-cat=\"bleeding\"]').classList.contains('sel')");
  check("explain: the byte map has a cell per byte; arrow keys move, Enter pins the symbols, a category links both ways",
    cells === pack({ codec: { id: cycleLogId }, input: e.bytes }).length && read.startsWith("Byte 5:") && panelText.startsWith("Byte 5") && linked && !p.logs.length, `${cells} cells; "${read.slice(0, 40)}"; panel ${panelText.length} chars; linked ${linked} ${p.logs.join(" ")}`);
}

/* ---------------- 7. the calendar import ---------------- */
{
  const { importIcs } = await import("../../../codecs/cycle-log/import-ics.ts");
  const { CALENDAR_YEAR_ICS } = await import("../../../codecs/cycle-log/calendar-sample.ts");
  const { model } = importIcs(CALENDAR_YEAR_ICS, { window: { start: "2026-01-01", days: 365 } });
  const e = encodeModel(codec, JSON.stringify(model));
  const expected = e.status === 0 ? bytesToDigits(pack({ codec: { id: cycleLogId }, input: e.bytes })) : `(refused: ${e.text})`;
  await p.viewport(390, 16);
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/import/#sample`, "document.querySelector('#make')", 30000);
  await p.ev("document.getElementById('make').click()");
  await p.waitFor("document.getElementById('open')", 20000).catch(() => {});
  const href = await p.ev<string>("document.getElementById('open')?.getAttribute('href') ?? ''");
  check("import: the sample calendar makes the codec's card", href === `../view/#shc2:/${expected}` && !p.logs.length, `${href.slice(0, 60)}… ${p.logs.join(" ")}`);
  if (shots) await p.shot(`${out}/import-result-390.png`, { full: true });
  await p.ev("document.getElementById('open').click()");
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  const t = await p.ev<string>("document.querySelector('#summary')?.innerText ?? ''");
  const span = datedSpan(model)!;
  const fmtSpan = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  check("import: the viewer opens the imported calendar record", t.includes(fmtSpan(span.start)) && t.includes(fmtSpan(span.end)), t.slice(0, 160));
}

/* ---------------- 8. the link form ---------------- */
{
  await p.viewport(390, 16);
  const bytes = digitsToBytes(cards.get("copper-iud")!.digits);
  const link = toLinkText(bytes, base + "#");
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=copper-iud`, "!!document.querySelector('#summary')", 30000);
  const fromSample = await recordText();
  await p.goto("about:blank");
  await p.goto(link);
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  check("a link-form card at the root opens the same record as the digits", (await recordText()) === fromSample && /opened from a link/.test(await p.ev<string>("document.querySelector('#card').textContent")), `${link.length} characters`);
  // pasted into the viewer's box: the full link, then the bare text
  for (const [label, text] of [["full link", link], ["bare shc2:/b/ text", link.slice(link.indexOf("shc2:/"))]] as const) {
    await p.goto("about:blank");
    await p.goto(`${base}view/`, "!!document.querySelector('#paste')", 30000);
    await p.ev(`document.getElementById('paste').value = ${JSON.stringify(text)}; document.getElementById('show').click()`);
    await p.waitFor("!!document.querySelector('#summary')", 30000).catch(() => {});
    check(`pasting a card's ${label} into the viewer opens the record`, (await recordText()) === fromSample);
  }
  // Copy link: the clipboard gets exactly the link, which reads back to the card
  await p.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: new URL(base).origin });
  await p.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  for (const [label, url, ready] of [["viewer", `${base}view/#sample=copper-iud`, "!!document.querySelector('#copy-link')"], ["lab", `${base}codecs/cycle-log/lab/#p=copper-iud`, "document.body.dataset.ready && document.querySelector('#copy-link')"]] as const) {
    await p.goto("about:blank");
    await p.goto(url, ready, 30000);
    await p.ev("document.querySelector('#copy-link [data-copy]').click()");
    await p.waitFor("document.querySelector('#copy-link [data-copy-status]').textContent.length > 0", 5000).catch(() => {});
    const copied = await p.ev<string>("navigator.clipboard.readText().catch(e => 'ERROR ' + e.message)");
    const shown = await p.ev<string>("document.querySelector('#copy-link [data-copy-text]').value");
    let back = new Uint8Array();
    try { back = cardBytesFromText(copied); } catch { /* reported below */ }
    check(`${label}: Copy link copies the card's link, which reads back to the same card`, copied === link && shown === link && back.length === bytes.length && back.every((b, i) => b === bytes[i]), copied.slice(0, 80));
  }
  // a card cut short fails its check: the digits without their last 3, and the link form without its last 2 characters
  for (const [label, frag] of [["digits less 3", `#shc2:/${cards.get("copper-iud")!.digits.slice(0, -3)}`], ["link form less 2 characters", link.slice(link.indexOf("#"), -2)]] as const) {
    await p.goto("about:blank");
    await p.goto(`${base}view/${frag}`);
    await p.waitFor("!!document.querySelector('[role=alert]') || !!document.querySelector('#summary')", 15000).catch(() => {});
    const alert = await p.ev<string>("document.querySelector('[role=alert]')?.textContent ?? ''");
    const record = await p.ev<boolean>("!!document.querySelector('#summary')");
    check(`a card cut short (${label}) is refused with the plain message and no record`, /incomplete or was changed on the way/.test(alert) && !record, alert.slice(0, 120));
  }
  // malformed link text
  await p.goto("about:blank");
  await p.goto(`${base}view/#shc2:/b/AAAA$$$`);
  await p.waitFor("!!document.querySelector('[role=alert]')", 15000).catch(() => {});
  const msg = await p.ev<string>("document.querySelector('[role=alert]')?.textContent ?? ''");
  check("malformed link text says plainly what is wrong", /only letters, digits/.test(msg), msg.slice(0, 120));
  if (shots) { await p.goto("about:blank"); await p.goto(`${base}view/#sample=copper-iud`, "!!document.querySelector('#copy-link')", 30000); await p.ev("document.querySelector('#card').scrollIntoView()"); await p.shot(`${out}/viewer-copy-link-390.png`, {}); }
}

/* ---------------- 9. the day panel, used: pin a day and step 60 days across a cycle boundary ---------------- */
for (const [w, f] of sizes) {
  for (const name of ["power-tracker", "near-empty", "wellness-diary"]) {
    await p.viewport(w, f);
    p.logs.length = 0;
    await p.goto("about:blank");
    await p.goto(`${base}view/#sample=${name}`, "!!document.querySelector('#summary') && !!document.querySelector('#day .dp-body')", 30000);
    await Bun.sleep(300);
    // a start 30 days before the end of the first complete cycle (or day 100 when there is none)
    const day0 = await p.ev<number>(`(() => { const rows = [...document.querySelectorAll('ol.cycles .strip')]; const first = rows[0]?.querySelector('[data-i]'); const second = rows[1]?.querySelector('[data-i]'); if (first && second) return Math.max(0, +second.dataset.i - 30); return 100; })()`);
    await p.ev(`document.querySelector('.cal [data-i="${day0}"]').click()`);
    await Bun.sleep(150);
    const state = () => p.ev<{ box: string; y: number; cellOk: boolean; title: string }>(`(() => {
      const panel = document.getElementById('day'); const b = panel.getBoundingClientRect();
      const cell = document.querySelector('.cal .sel-day'); const c = cell ? cell.getBoundingClientRect() : null;
      const fixed = getComputedStyle(panel).position === 'fixed';
      const limit = fixed ? b.top : innerHeight;
      const cellOk = !!c && c.top >= 0 && c.bottom <= limit + 0.5 && (fixed || c.right <= b.left + 0.5);
      return { box: [b.left, b.top, b.width, b.height].map(Math.round).join(','), y: Math.round(scrollY), cellOk, title: document.getElementById('dp-title')?.textContent ?? '' };
    })()`);
    const first = await state();
    let stable = true, visible = first.cellOk, steps = 0;
    const titles = new Set<string>();
    for (let k = 0; k < 60; k++) {
      await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
      const s2 = await state();
      if (s2.box !== first.box || s2.y !== first.y) stable = false;
      if (!s2.cellOk) visible = false;
      titles.add(s2.title);
      steps++;
      if (k === 30 && shots) await p.shot(`${out}/daypanel-${name}-${w}-${f}.png`, { viewport: true });
    }
    check(`day panel: ${name} at ${w}px/${f}px keeps its box and the page still over 60 steps, the day stays visible`, stable && visible && titles.size === 60 && !p.logs.length,
      `box ${first.box}, scroll ${first.y}, stable ${stable}, visible ${visible}, ${titles.size} distinct days ${p.logs.join(" ")}`);
  }
}

/* ---------------- 9b. the day panel on narrow screens: a one-line bar until a day is chosen ---------------- */
// as on a phone: navigator.share takes files (stubbed; headless Chromium has no share sheet)
const phoneShare = (await p.send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(Navigator.prototype, 'share', { value: async () => {}, configurable: true, writable: true }); Object.defineProperty(Navigator.prototype, 'canShare', { value: () => true, configurable: true, writable: true });" })).identifier;
for (const [w, f] of sizes.filter(([w]) => w < 1088)) {
  await p.viewport(w, f);
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=copper-iud`, "!!document.querySelector('#summary') && !!document.querySelector('#day .dp-body') && document.querySelector('#copy-link')?.dataset.shareMode", 30000);
  const bar = () => p.ev<{ h: number; top: number; state: string; text: string }>("(() => { const d = document.getElementById('day'); const r = d.getBoundingClientRect(); return { h: Math.round(r.height), top: Math.round(r.top), state: d.dataset.state, text: d.innerText.trim() }; })()");
  const idle = await bar();
  check(`day panel at ${w}px/${f}px: before a day is chosen it is a bar no taller than 15% of the screen`, idle.state === "idle" && idle.h <= 0.15 * 900 && /^Tap a day/.test(idle.text), `${idle.h}px of 900, "${idle.text}"`);
  // the Share button, scrolled to just above the bar, is wholly visible and is what a tap there hits
  await p.ev("(() => { const b = document.querySelector('#copy-link [data-share]'); const r = b.getBoundingClientRect(); const barTop = document.getElementById('day').getBoundingClientRect().top; scrollBy(0, r.bottom - barTop + 8); })()");
  await Bun.sleep(100);
  const btn = await p.ev<{ ok: boolean; detail: string }>("(() => { const b = document.querySelector('#copy-link [data-share]'); const r = b.getBoundingClientRect(); const barTop = document.getElementById('day').getBoundingClientRect().top; const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { ok: r.top >= 0 && r.bottom <= barTop && (hit === b || b.contains(hit)), detail: `${b.textContent} ${Math.round(r.top)}-${Math.round(r.bottom)}, bar at ${Math.round(barTop)}, hit ${hit?.tagName}` }; })()");
  if (shots) await p.shot(`${out}/daybar-idle-${w}-${f}.png`, { viewport: true });
  check(`day panel at ${w}px/${f}px: with the bar showing, the Share button can be seen whole and tapped`, btn.ok, btn.detail);
  // a tap opens the sheet with the day above it; Close returns to the bar and to the cell
  await p.ev("document.querySelector('.cal').scrollIntoView({ block: 'end' })");
  await p.ev("document.querySelector('.cal [data-i=\"40\"]').click()");
  await Bun.sleep(150);
  const open = await bar();
  const cellOk = await p.ev<boolean>("(() => { const c = document.querySelector('.cal .sel-day').getBoundingClientRect(); return c.top >= 0 && c.bottom <= document.getElementById('day').getBoundingClientRect().top; })()");
  if (shots) await p.shot(`${out}/daybar-pinned-${w}-${f}.png`, { viewport: true });
  await p.ev("document.querySelector('#day [data-dp=close]').click()");
  await Bun.sleep(150);
  const closed = await bar();
  const focus = await p.ev<string>("document.activeElement?.getAttribute('data-i') ?? ''");
  check(`day panel at ${w}px/${f}px: a tap opens the sheet (at most 45% of the screen) with the day visible above it; Close returns to the bar and to the day's cell`,
    open.state === "day" && open.h <= 0.45 * 900 && cellOk && closed.state === "idle" && closed.h === idle.h && focus === "40" && !p.logs.length,
    `open ${open.h}px, day visible ${cellOk}, closed ${closed.state} ${closed.h}px, focus on day ${focus} ${p.logs.join(" ")}`);
}
await p.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: phoneShare });

/* ---------------- 10. Send this record: share sheet payloads, fallbacks, and the picture's survival ---------------- */
{
  // Headless Chromium has no share sheet: each case stubs navigator.share / canShare before the page loads.
  const stub = (mode: "files" | "linkonly" | "none" | "abort" | "fail") => `(() => {
    window.__shares = [];
    for (const k of ["share", "canShare"]) { try { delete Navigator.prototype[k]; } catch {} }
    if (${JSON.stringify(mode)} === "none") return;
    const share = async (d) => { window.__shares.push(d);
      if (${JSON.stringify(mode)} === "abort") throw new DOMException("Share canceled", "AbortError");
      if (${JSON.stringify(mode)} === "fail") throw new DOMException("Permission denied", "NotAllowedError"); };
    Object.defineProperty(Navigator.prototype, "share", { value: share, configurable: true, writable: true });
    Object.defineProperty(Navigator.prototype, "canShare", { value: (d) => ${JSON.stringify(mode)} !== "linkonly" || !(d && d.files && d.files.length), configurable: true, writable: true });
  })()`;
  let scriptId = "";
  const useStub = async (mode: Parameters<typeof stub>[0]) => {
    if (scriptId) await p.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptId });
    scriptId = (await p.send("Page.addScriptToEvaluateOnNewDocument", { source: stub(mode) })).identifier;
  };
  const open = async (url: string) => {
    await p.goto("about:blank");
    await p.goto(url, "document.querySelector('#copy-link')?.dataset.shareMode", 30000);
  };
  const lastShare = () => p.ev<any>(`(async () => { const d = window.__shares.at(-1); if (!d) return null;
    const f = d.files?.[0]; const dims = f ? await createImageBitmap(f).then((b) => [b.width, b.height]) : null;
    return { n: window.__shares.length, keys: Object.keys(d).sort().join(","), text: d.text ?? null, files: (d.files ?? []).map((x) => ({ name: x.name, type: x.type, size: x.size })), dims }; })()`);
  const visible = (sel: string) => p.ev<boolean>(`(() => { const e = document.querySelector('#copy-link ${sel}'); return !!e && !e.hidden && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`);
  const statusText = () => p.ev<string>("document.querySelector('#copy-link [data-copy-status]').textContent");

  await p.viewport(390, 16);
  await p.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await p.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: new URL(base).origin });
  // the three options, with file sharing available
  await useStub("files");
  p.logs.length = 0;
  await open(`${base}view/#sample=copper-iud`);
  const link = await p.ev<string>("document.querySelector('#copy-link [data-copy-text]').value");
  const def = await p.ev<string>("document.querySelector('#copy-link input[type=radio]:checked')?.value ?? ''");
  check("share: with file sharing, the three options are offered and the default is QR code and link",
    def === "both" && await visible("[data-share]") && await visible("[data-choice=qr]") && await visible("[data-save]") && await visible("[data-copy]"), `default ${def}`);
  const expect = { both: { keys: "files,text", text: link, files: 1 }, qr: { keys: "files", text: null, files: 1 }, link: { keys: "text", text: link, files: 0 } } as const;
  for (const choice of ["qr", "link", "both"] as const) {
    await p.ev(`document.querySelector('#copy-link input[value=${choice}]').click()`);
    await p.ev("document.querySelector('#copy-link [data-share]').click()");
    await Bun.sleep(300);
    const d = await lastShare();
    const e = expect[choice];
    const fileOk = e.files === 0 ? d?.files.length === 0 : d?.files.length === 1 && /^cycle-record-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}-qr\.png$/.test(d.files[0].name) && d.files[0].type === "image/png" && d.files[0].size > 5000 && d.dims[0] >= 1200 && d.dims[0] % 1 === 0;
    check(`share: "${choice}" sends ${e.keys.replace(",", " and ")}${e.text ? " (the link as text)" : ""}`, !!d && d.keys === e.keys && d.text === e.text && fileOk && /shared/i.test(await statusText()),
      JSON.stringify(d));
  }
  // the choice is kept for the session
  await p.ev(`document.querySelector('#copy-link input[value=qr]').click()`);
  await open(`${base}view/#sample=near-empty`);
  const kept = await p.ev<string>("document.querySelector('#copy-link input[type=radio]:checked')?.value ?? ''");
  await p.ev(`document.querySelector('#copy-link input[value=both]').click()`);
  check("share: the last choice is kept for the session, and nothing of the record is stored", kept === "qr" && await p.ev<boolean>("Object.keys(sessionStorage).join() === 'shc2-share-choice' && localStorage.length === 0"), `kept ${kept}`);

  // the picture scans: as shared, after a JPEG round trip at quality 60, after a downscale to 1024 px
  const scan = (f: string) => Bun.spawnSync(["zbarimg", "-Sdisable", "-Sqrcode.enable", "--raw", "-q", f]).stdout.toString().trim();
  const survival: string[] = [];
  for (const name of ["near-empty", "copper-iud", "wellness-diary", "power-tracker"]) {
    await open(`${base}view/#sample=${name}`);
    await p.ev("document.querySelector('#copy-link [data-share]').click()");
    await Bun.sleep(300);
    const b64 = await p.ev<string>(`(async () => { const f = window.__shares.at(-1).files[0]; const u = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); })()`);
    const png = `${out}/share-${name}.png`;
    await Bun.write(png, Buffer.from(b64, "base64"));
    const expected = `${base}#shc2:/${cards.get(name)!.digits}`;
    const version = await p.ev<string>("document.querySelector('#card').textContent.match(/QR version (\\d+), (\\d+) modules/)?.slice(1).join('/') ?? ''");
    const side = Bun.spawnSync(["magick", "identify", "-format", "%w", png]).stdout.toString().trim();
    const variants: [string, string[]][] = [["as shared", []], ["JPEG q60", ["-quality", "60"]], ["1024 px", ["-resize", "1024x1024"]], ["1024 px + JPEG q60", ["-resize", "1024x1024", "-quality", "60"]], ["800 px", ["-resize", "800x800"]], ["600 px", ["-resize", "600x600"]], ["450 px", ["-resize", "450x450"]], ["600 px + JPEG q30", ["-resize", "600x600", "-quality", "30"]], ["code only, caption cut off", ["-crop", `${side}x${side}+0+0`, "+repage"]]];
    const res: string[] = [];
    let required = true;
    for (const [label, args] of variants) {
      let f = png;
      if (args.length) {
        f = `${out}/share-${name}-${label.replace(/\W+/g, "-")}.${label.includes("JPEG") ? "jpg" : "png"}`;
        Bun.spawnSync(["magick", png, ...args, f]);
      }
      const ok = scan(f) === expected;
      if (["as shared", "JPEG q60", "1024 px"].includes(label) && !ok) required = false;
      res.push(`${label} ${ok ? "scans" : "does not scan"}`);
    }
    const dims = Bun.spawnSync(["magick", "identify", "-format", "%wx%h", png]).stdout.toString().trim();
    survival.push(`${name} (version/modules ${version}, ${dims}): ${res.join("; ")}`);
    check(`share: the ${name} picture scans to the page's QR text as shared, after JPEG quality 60 and after a downscale to 1024 px`, required, `${dims}: ${res.join("; ")}`);
  }
  console.log("PNG survival:\n  " + survival.join("\n  "));

  // a share sheet the person closes says nothing; another failure is reported plainly
  await useStub("abort");
  p.logs.length = 0;
  await open(`${base}view/#sample=minimal`);
  await p.ev("document.querySelector('#copy-link [data-share]').click()"); await Bun.sleep(300);
  const aborted = await statusText();
  check("share: closing the share sheet (AbortError) shows nothing and logs nothing", aborted === "" && !p.logs.length, JSON.stringify(aborted));
  await useStub("fail");
  await open(`${base}view/#sample=minimal`);
  await p.ev("document.querySelector('#copy-link [data-share]').click()"); await Bun.sleep(300);
  const failedMsg = await statusText();
  check("share: another share error is shown plainly", /^Could not share: Permission denied/.test(failedMsg), failedMsg);

  // share exists but cannot take files: only the link is offered, and Save QR image
  await useStub("linkonly");
  await open(`${base}view/#sample=copper-iud`);
  await p.ev("document.querySelector('#copy-link [data-share]').click()"); await Bun.sleep(300);
  const lo = await lastShare();
  check("share: without file sharing, the button shares the link alone; no picture options; Save QR image is offered",
    lo?.keys === "text" && lo.text === link && !(await visible("[data-share-choices]")) && await p.ev<string>("document.querySelector('#copy-link [data-share]').textContent") === "Share link" && await visible("[data-save]"), JSON.stringify(lo));

  // no navigator.share at all (most desktops): Save QR image, Copy link, and Copy QR image where the clipboard takes PNG
  await useStub("none");
  await open(`${base}view/#sample=copper-iud`);
  const clipPng = await p.ev<boolean>("typeof ClipboardItem !== 'undefined' && (typeof ClipboardItem.supports !== 'function' || ClipboardItem.supports('image/png'))");
  const mode = await p.ev<string>("document.querySelector('#copy-link').dataset.shareMode");
  check("share: without navigator.share the block offers Save QR image and Copy link, Copy QR image only where supported, and no Share button",
    mode === "none" && !(await visible("[data-share]")) && await visible("[data-save]") && await visible("[data-copy]") && (await visible("[data-copy-img]")) === clipPng, `mode ${mode}, PNG clipboard ${clipPng}`);
  if (clipPng) {
    await p.ev("document.querySelector('#copy-link [data-copy-img]').click()"); await Bun.sleep(500);
    const t = await p.ev<string>("navigator.clipboard.read().then((items) => items.flatMap((i) => i.types).join(',')).catch((e) => 'ERROR ' + e.message)");
    check("share: Copy QR image puts a PNG on the clipboard", /image\/png/.test(t) && /Copied the QR image/.test(await statusText()), t);
  }
  const dl = await p.ev<string>(`(() => { let got = ''; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { got = this.download + ' ' + this.href.slice(0, 5); }; document.querySelector('#copy-link [data-save]').click(); HTMLAnchorElement.prototype.click = orig; return got; })()`);
  check("share: Save QR image downloads the picture named for the record's date span (cycle-record-<start>_<end>-qr.png)", /^cycle-record-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}-qr\.png blob:$/.test(dl), dl);

  // layout of the block with all options shown, at each size, in the viewer and the import result
  await useStub("files");
  for (const [w, f] of sizes) {
    await p.viewport(w, f);
    await open(`${base}view/#sample=copper-iud`);
    const over = await p.ev<number>("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    // with the QR section scrolled to the top, the Share button is in view above the day panel's sheet
    const top = await p.ev<number>("Math.round(document.querySelector('#copy-link [data-share]').getBoundingClientRect().bottom - document.querySelector('#card').getBoundingClientRect().top)");
    const room = await p.ev<number>("(() => { const d = document.getElementById('day'); return Math.round(d && getComputedStyle(d).position === 'fixed' && !d.hidden ? d.getBoundingClientRect().top : innerHeight); })()");
    await p.ev("document.querySelector('#card').scrollIntoView()");
    if (shots) await p.shot(`${out}/share-block-${w}-${f}.png`, { viewport: true });
    check(`share: the block fits at ${w}px/${f}px and the Share button is in view when the QR section is scrolled to the top`, over <= 0 && top <= room && !p.logs.length, `overflow ${over}, button ends ${top}px below the section top, ${room}px in view ${p.logs.join(" ")}`);
  }
  await p.viewport(390, 16);
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/import/#sample`, "document.querySelector('#make')", 30000);
  await p.ev("document.getElementById('make').click()");
  await p.waitFor("document.querySelector('#result #copy-link')?.dataset.shareMode", 20000).catch(() => {});
  await p.ev("document.querySelector('#copy-link [data-share]')?.click()"); await Bun.sleep(300);
  const imp = await lastShare();
  const impLink = await p.ev<string>("document.querySelector('#copy-link [data-copy-text]')?.value ?? ''");
  let impBytes = new Uint8Array();
  try { impBytes = cardBytesFromText(impLink); } catch { /* reported below */ }
  const openHref = await p.ev<string>("document.getElementById('open')?.getAttribute('href') ?? ''");
  check("share: the import result offers the same block, and shares its picture and link", imp?.keys === "files,text" && imp.text === impLink && openHref === `../view/#shc2:/${bytesToDigits(impBytes)}`, JSON.stringify(imp)?.slice(0, 160));
  await p.ev("document.querySelector('#result').scrollIntoView()");
  if (shots) await p.shot(`${out}/share-import-390-16.png`, { viewport: true });
  await p.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptId });
}

/* ---------------- 11. the fit page ---------------- */
{
  const settled = async (action: string, timeout = 60000) => {
    const before = await p.ev<string>("document.body.dataset.ready ?? ''");
    await p.ev(action);
    await p.waitFor(`document.body.dataset.settled && (document.body.dataset.ready ?? '') !== ${JSON.stringify(before)}`, timeout);
    await Bun.sleep(50);
  };
  /** The rule table as shown: each listed row's rule, switch, what it saves and the card after it; the size line's place. */
  const tableRows = () => p.ev<{ key: string; on: boolean; saves: string; bytes: string; line: boolean }[]>("[...document.querySelectorAll('#plan-table tbody tr')].map((tr) => tr.id === 'size-line' ? { key: '', on: false, saves: '', bytes: '', line: true } : ({ key: tr.dataset.rule, on: tr.querySelector('input[data-on]').checked, saves: tr.querySelector('td[data-label=\"Saves\"]').textContent, bytes: tr.querySelector('td[data-label=\"Card bytes\"]').textContent, line: false }))");
  const resultBytes = () => p.ev<string>("document.getElementById('result-bytes')?.textContent ?? ''");
  await p.viewport(1280, 16);
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/fit/`, "document.body.dataset.ready && document.body.dataset.settled", 60000);
  // the default table is the planner's plan: for the five largest samples at Version 22-L with the link, the card the
  // table makes is the card plan.ts makes for the same Bundle
  const unknown = Object.keys(REASONS).filter((k) => !REASON_TEXT[k]);
  check("fit: the page has its own plain-language text for every reason code lift.ts can give", !unknown.length, unknown.join(", "));
  for (const name of ["power-tracker", "own-vocabulary", "wellness-diary", "timestamped", "bp-twice-daily"]) {
    await settled(`(() => { const s = document.getElementById('start'); s.value = 'sample:${name}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 180000);
    const lifted = lift(JSON.parse(stringify(toBundle(SAMPLES.find((x) => x.name === name)!.model))), {});
    const expected = await fitPlan(lifted.model!, { version: 22, level: "L", form: "viewer" }, {});
    const got = await resultBytes();
    const which = await p.ev<string>("document.getElementById('table-which')?.textContent ?? ''");
    check(`fit: ${name}'s default rule table is the planner's plan: the card it makes is plan.ts's card for the same Bundle (Version 22-L with the link)`,
      got === expected.card.toLocaleString("en-US") && /planner's order/.test(which) && !p.logs.length, `page ${got}, plan.ts ${expected.card}; ${which} ${p.logs.join(" ")}`);
  }
  // every starting point is read, with the outcome its kind promises
  const options = await p.ev<string[]>("[...document.querySelectorAll('#start option')].map((o) => o.value).filter((v) => v !== 'pasted')");
  const bad: string[] = [];
  for (const v of options) {
    await settled(`(() => { const s = document.getElementById('start'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 180000).catch(() => bad.push(`${v}: timed out`));
    const state = await p.ev<{ counts: boolean; blocked: boolean; plan: boolean }>("({ counts: !!document.getElementById('counts'), blocked: !!document.getElementById('blocked'), plan: !!document.getElementById('plan-table') })");
    const variant = v.startsWith("variant:") ? VARIANTS.find((x) => x.name === v.slice(8)) : null;
    const ok = variant?.expect === "blocked" ? state.blocked && !state.counts : state.counts && state.plan && !state.blocked;
    if (!ok) bad.push(`${v}: ${JSON.stringify(state)}`);
  }
  check(`fit: each of the ${options.length} starting points is read; the blocking variants show their items and the others reach a plan`, !bad.length && !p.logs.length, `${bad.join("; ")} ${p.logs.join(" ")}`);
  // a blocked variant unblocks when its group is allowed
  await settled(`(() => { const s = document.getElementById('start'); s.value = 'variant:entered-in-error rows'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const groups = await p.ev<string[]>("[...document.querySelectorAll('[data-allow]')].map((c) => c.dataset.allow + (c.checked ? ' on' : ' off'))");
  await settled("document.querySelector('[data-allow=retracted]').click()");
  const after = await p.ev<{ counts: string; plan: boolean; blocked: boolean }>("({ counts: document.getElementById('counts')?.innerText ?? '', plan: !!document.getElementById('plan-table'), blocked: !!document.getElementById('blocked') })");
  check("fit: an entered-in-error variant is refused with its items and a group checkbox, off by default; allowing the group leaves the rows out and goes on",
    groups.join() === "retracted off" && !after.blocked && after.plan && /4\s+not carried in full/.test(after.counts), `${groups.join()}; ${after.counts.replace(/\s+/g, " ")}`);
  // the table: switching a row off above the size line moves the line; reordering changes savings, not the card
  await settled(`(() => { const s = document.getElementById('start'); s.value = 'sample:power-tracker'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 90000);
  const t0 = await tableRows();
  const lineAt = (t: typeof t0) => t.findIndex((r) => r.line);
  // the last checked row above the size line: without it the card no longer fits
  const lineRow = lineAt(t0);
  const firstOn = Number(await p.ev<string>(`document.querySelectorAll('#plan-table tbody tr')[${lineRow - 1}]?.dataset.i ?? '-1'`));
  await settled(`document.querySelector('[data-on="${firstOn}"]').click()`, 90000);
  const t1 = await tableRows();
  await settled(`document.querySelector('[data-on="${firstOn}"]').click()`, 90000);
  const bytes0 = await resultBytes();
  // swap the first two checked rows: each saves something else, the card is the same
  await settled(`document.querySelector('[data-down="0"]').click()`, 90000);
  const t2 = await tableRows();
  const bytes2 = await resultBytes();
  const hash2 = await p.ev<string>("location.hash");
  check("fit: switching off the last checked row above the size line moves the line down (or away, when nothing checked fits); swapping two rows changes what each saves but not the card",
    (lineAt(t1) === -1 || lineAt(t1) > lineAt(t0)) && t2[0]!.key === t0[1]!.key && t2[1]!.key === t0[0]!.key && (t2[0]!.saves !== t0[1]!.saves || t2[1]!.saves !== t0[0]!.saves) && bytes2 === bytes0 && /rules=/.test(hash2),
    `line ${lineAt(t0)} → ${lineAt(t1)}; ${t0.slice(0, 2).map((r) => `${r.key} ${r.saves}`).join(", ")} → ${t2.slice(0, 2).map((r) => `${r.key} ${r.saves}`).join(", ")}; card ${bytes0} / ${bytes2}`);
  await settled("document.getElementById('planner-order').click()", 90000);
  // order matters: with every time of day dropped above, rounding one series' times has nothing left to do
  await settled(`(() => { const s = document.getElementById('start'); s.value = 'sample:bp-twice-daily'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 180000);
  const idx = await p.ev<number>("[...document.querySelectorAll('#more-rules tr[data-rule]')].find((r) => r.dataset.rule.startsWith('times:custom:'))?.dataset.i ?? -1");
  await settled(`(() => { document.getElementById('more-rules').open = true; document.querySelector('[data-on="${idx}"]').click(); })()`, 90000);
  const moved = await p.ev<{ i: string; rung: string }>("(() => { const r = [...document.querySelectorAll('#plan-table tr[data-rule]')].find((x) => x.dataset.rule.startsWith('times:custom:')); return { i: r?.dataset.i ?? '', rung: r?.querySelector('select')?.value ?? '' }; })()");
  await settled(`(() => { const s = document.querySelector('[data-rung="${moved.i}"]'); s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 90000);
  const nothing = await p.ev<string>(`document.querySelector('#plan-table tr[data-i="${moved.i}"] td[data-label="Saves"]')?.textContent ?? ''`);
  check("fit: order matters: rounding one series' times after every time was dropped has nothing left to do and saves 0", idx >= 0 && moved.i !== "" && nothing === "nothing left to do", `row ${idx} → ${moved.i}; ${nothing}`);
  await settled("document.getElementById('planner-order').click()", 90000);
  // every row listed is an option the lifter's approval table allows
  const allKeys = await p.ev<string[]>("[...document.querySelectorAll('tr[data-rule]')].map((r) => r.dataset.rule)");
  const altering = (x: string) => {
    const m = /^([a-z-]+)\((.*?)(?: > (.*?))?(?:, ([^,]+))?\)$/.exec(x);
    if (!m) return true;
    const param = m[4] == null ? undefined : /^\d+$/.test(m[4]) ? Number(m[4]) : m[4];
    return !allowed({ kind: m[1] as Step["kind"], scope: m[2]!, ...(m[3] ? { component: m[3] } : {}), ...(param != null ? { param } : {}) });
  };
  const stepRows = allKeys.filter((k) => k.startsWith("steps:")).flatMap((k) => k.slice(6).split("|"));
  check("fit: every step behind a listed row is one the lifter's approval table allows", !stepRows.some(altering), stepRows.filter(altering).join(", "));
  // an unreachable target with the rules as set: every row switched off, 300 bytes
  await settled("(() => { document.querySelector('input[name=tkind][value=bytes]').checked = true; const b = document.getElementById('tbytes'); b.value = '300'; b.dispatchEvent(new Event('change', { bubbles: true })); })()", 180000);
  const onNow = await p.ev<number[]>("[...document.querySelectorAll('#plan-table input[data-on]')].filter((c) => c.checked).map((c) => +c.dataset.on)");
  for (const i of onNow) await settled(`document.querySelector('[data-on="${i}"]').click()`, 90000);
  const unreach = await p.ev<string>("document.getElementById('unreachable')?.innerText ?? ''");
  check("fit: an unreachable target is said plainly, with the smallest card the rules as set allow", /cannot be reached/.test(unreach) && /smallest card they allow is [\d,]+ bytes/.test(unreach), unreach.slice(0, 200));
  await settled("document.getElementById('planner-order').click()", 90000);
  await settled("(() => { document.querySelector('input[name=tkind][value=qr]').checked = true; const v = document.getElementById('tver'); v.value = '22'; v.dispatchEvent(new Event('change', { bubbles: true })); })()", 180000);
  // vitals-follow-up at Version 16-L with the link: blood pressure stays readings, kept or left out whole, never rounded
  await settled(`(() => { const s = document.getElementById('start'); s.value = 'sample:vitals-follow-up'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 90000);
  await settled("(() => { document.querySelector('input[name=tkind][value=qr]').checked = true; const v = document.getElementById('tver'); v.value = '16'; v.dispatchEvent(new Event('change', { bubbles: true })); })()", 90000);
  const vit = await p.ev<{ bytes: string; bp: string; receiver: boolean; unreachable: boolean }>("({ bytes: document.getElementById('result-bytes')?.textContent ?? '', bp: [...document.querySelectorAll('#compare tr')].find((tr) => /Blood pressure/.test(tr.textContent))?.innerText.split(String.fromCharCode(9)).join(' | ') ?? '', receiver: !!document.getElementById('receiver'), unreachable: !!document.getElementById('unreachable') })");
  const vModel = lift(JSON.parse(stringify(toBundle(SAMPLES.find((x) => x.name === "vitals-follow-up")!.model))), {}).model!;
  const vPlan = await fitPlan(vModel, { version: 16, level: "L", form: "viewer" }, {});
  check("fit: vitals-follow-up reaches Version 16-L with the link as plan.ts does, and blood pressure is compared by amount, never by resolution",
    vPlan.met && !vit.unreachable && vit.bytes === vPlan.card.toLocaleString("en-US") && !!vit.bp && !/mmHg/.test(vit.bp), `${vit.bytes} vs ${vPlan.card}; ${vit.bp}`);
  for (const [w, f] of sizes) {
    await p.viewport(w, f);
    await Bun.sleep(400);
    if (shots) await p.shot(`${out}/fit-vitals-16L-${w}-${f}.png`, { full: true });
  }
  await settled(`(() => { const s = document.getElementById('start'); s.value = 'sample:power-tracker'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 90000);
  await p.ev("document.getElementById('more-rules') && (document.getElementById('more-rules').open = true)");
  await settled("(() => { document.querySelector('input[name=tkind][value=bytes]').checked = true; const b = document.getElementById('tbytes'); b.value = '300'; b.dispatchEvent(new Event('change', { bubbles: true })); })()", 90000);
  for (const [w, f] of sizes) {
    await p.viewport(w, f);
    await Bun.sleep(400);
    await p.ev("document.querySelectorAll('#app details').forEach((d) => d.open = true)");
    await Bun.sleep(200);
    const layout = await p.ev<string>(LAYOUT);
    if (shots) await p.shot(`${out}/fit-unreachable-${w}-${f}.png`, { full: true });
    check(`fit: with every section open and an unreachable target, nothing runs past the edge at ${w}px/${f}px`, !layout, layout);
  }
}

/* ---------------- 12. alignment, at phone widths with text at 1.0 and 1.3, and at 1280 ---------------- */
{
  const ALIGN = readFileSync(join(import.meta.dir, "align-check.js"), "utf8");
  // text scale 1.3: the root font size the pages get from <meta name="text-scale"> with a 1.3 system text size
  const alignSizes: [number, number][] = [[360, 16], [390, 16], [412, 16], [360, 21], [390, 21], [412, 21], [1280, 16]];
  const alignPages = ["", "view/", "view/#sample=copper-iud", `view/#shc2:/${cards.get("minimal")!.digits}`, "codecs/", "codecs/cycle-log/", "codecs/cycle-log/import/", "codecs/cycle-log/import/#sample", "codecs/cycle-log/lab/", "codecs/cycle-log/explain/", "codecs/cycle-log/fit/", "scan-test/", "developers/",
    ...htmlFiles.filter((f) => /^(reference|codecs)\//.test(f)).map((f) => f.replace(/index\.html$/, ""))];
  const BRAND = `(() => { const mid = (r) => (r.top + r.bottom) / 2; const t = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
    const b = document.querySelector('.mark-title b'), sp = document.querySelector('.mark-title span'), logo = document.querySelector('.mark-link svg'), menu = document.querySelector('.menu > summary');
    const tb = t(b), ts = t(sp), oneLine = Math.abs(tb.top - ts.top) < 2;
    const menuShown = menu && menu.getBoundingClientRect().width > 0;
    const out = [];
    if (oneLine && Math.abs(tb.bottom - ts.bottom) > 1.5) out.push('title and subtitle baselines differ by ' + (tb.bottom - ts.bottom).toFixed(1));
    const titleMid = oneLine ? mid(tb) : (tb.top + ts.bottom) / 2;
    if (Math.abs(mid(logo.getBoundingClientRect()) - titleMid) > 2.5) out.push('logo centre ' + (mid(logo.getBoundingClientRect()) - titleMid).toFixed(1) + ' px from the title');
    if (menuShown && Math.abs(mid(menu.getBoundingClientRect()) - mid(logo.getBoundingClientRect())) > 2.5) out.push('Menu centre ' + (mid(menu.getBoundingClientRect()) - mid(logo.getBoundingClientRect())).toFixed(1) + ' px from the logo');
    return out; })()`;
  for (const [w, f] of alignSizes) {
    await p.viewport(w, f);
    const bad: string[] = [];
    for (const pg of alignPages) {
      await p.goto("about:blank");
      await p.goto(base + pg);
      try { await p.waitFor(READY, 30000); } catch { /* reported by the checks below */ }
      await Bun.sleep(pg.startsWith("explain") || pg.startsWith("lab") ? 500 : 200);
      // measure only once the page, its style sheets and its fonts are in, and layout has settled
      await p.waitFor("document.readyState === 'complete'", 15000).catch(() => {});
      await p.ev("document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))");
      const r = await p.ev<{ pad: string[]; center: string[]; edge: string[]; rowH: string[] }>(ALIGN);
      const brand = await p.ev<string[]>(BRAND);
      // the home page's code: the full column, or centred in it, never left short by accident
      if (pg === "") brand.push(...await p.ev<string[]>(`(() => { const q = document.querySelector('.hero-qr .qr'), c = document.querySelector('.hero-qr'); if (!q || !c) return []; const a = q.getBoundingClientRect(), b = c.getBoundingClientRect(); const full = Math.abs(a.width - b.width) <= 1, centred = Math.abs((a.left + a.right) / 2 - (b.left + b.right) / 2) <= 1; return full || centred ? [] : ['home QR card ' + Math.round(a.width) + ' px wide, neither the ' + Math.round(b.width) + ' px column nor centred in it']; })()`));
      const all = [...r.pad.map((x) => `inset: ${x}`), ...r.center.map((x) => `off-centre: ${x}`), ...r.edge.map((x) => `edge: ${x}`), ...r.rowH.map((x) => `row heights: ${x}`), ...brand.map((x) => `brand row: ${x}`)];
      if (all.length) bad.push(`${pg || "(home)"}: ${all.slice(0, 4).join("; ")}${all.length > 4 ? ` (+${all.length - 4})` : ""}`);
      if (shots && w === 412 && f === 21) await p.shot(`${out}/align-${(pg.replace(/#shc2:\/\d+/, "#card").replace(/[^a-z0-9]+/gi, "_") || "home").replace(/_$/, "")}-412-21.png`, { full: true });
    }
    check(`alignment at ${w}px/${f}px: controls have their text inset and centred, column children share the left edge, buttons in a row match heights, the brand row is on one line`, !bad.length, bad.slice(0, 6).join(" | "));
  }
  // option cards in one group are the same width
  await p.viewport(390, 16);
  const groups: string[] = [];
  for (const [pg, sel, ready] of [["codecs/cycle-log/fit/", "#target .presets button", "document.body.dataset.settled"], ["scan-test/", ".choices.narrow label", "document.querySelector('.choices')"], ["scan-test/", ".choices.wide label", "document.querySelector('.choices')"]] as const) {
    await p.goto("about:blank");
    await p.goto(base + pg, ready, 30000);
    const ws = await p.ev<number[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => Math.round(e.getBoundingClientRect().width))`);
    if (!ws.length || Math.max(...ws) - Math.min(...ws) > 1) groups.push(`${pg} ${sel}: ${ws.join(", ")}`);
  }
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=copper-iud`, "document.querySelector('#copy-link')?.dataset.shareMode", 30000);
  // the share choices only show where file sharing works: measure them shown
  const share = await p.ev<number[]>("(() => { document.querySelector('#copy-link [data-share-native]').hidden = false; return [...document.querySelectorAll('#copy-link .choices label')].map((e) => Math.round(e.getBoundingClientRect().width)); })()");
  if (!share.length || Math.max(...share) - Math.min(...share) > 1) groups.push(`share choices: ${share.join(", ")}`);
  check("alignment: option cards in one group have equal widths (fit targets, scan-test versions and levels, the Share choices)", !groups.length, groups.join("; "));
  // the bleeding grid: every state has its own fill or border, and none is a small glyph
  const sig = await p.ev<Record<string, string>>(`(() => { const out = {}; for (const c of ["f4", "f3", "f2", "f1", "fb", "f0", "nr"]) { const e = document.createElement("i"); e.className = "c " + c; e.style.cssText = "width:20px;height:20px;display:block"; document.querySelector('.cal').append(e); const cs = getComputedStyle(e), af = getComputedStyle(e, "::after"); out[c] = [cs.backgroundColor, cs.backgroundImage, cs.boxShadow, af.content].join(" / "); e.remove(); } return out; })()`);
  const vals = Object.values(sig);
  const glyph = Object.entries(sig).filter(([, v]) => !/\/ (none|normal)$/.test(v)).map(([k]) => k);
  check("bleeding grid: the four flow levels, bleeding without an amount, and the two ground states (recorded no, nothing recorded) each have a distinct fill or border, and none is drawn as a glyph", new Set(vals).size === vals.length && !glyph.length, glyph.length ? `glyphs on ${glyph.join(", ")}` : JSON.stringify(sig).slice(0, 300));
}

/* ---------------- 13. the fit page on a slow device ---------------- */
{
  await p.viewport(412, 16);
  await p.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  // a record that already fits: the answer is shown at once and the page does not look busy afterwards
  for (const name of ["wearable", "power-tracker"]) {
    await p.goto("about:blank");
    await p.goto(`${base}codecs/cycle-log/fit/#sample:${name}`);
    const t0 = Date.now();
    let read = 0, shown = 0, frontierDone = 0, barWhileShown = "";
    while (Date.now() - t0 < 60000) {
      const x = await p.ev<{ read: boolean; result: boolean; done: boolean; bar: string; settled: boolean }>("({ read: /^Read /.test(document.getElementById('source-line')?.textContent ?? ''), result: !!document.getElementById('result-bytes'), done: !!document.body?.dataset.settled && !!document.getElementById('plan-table'), bar: document.getElementById('busy')?.textContent ?? '', settled: !!document.body?.dataset.settled })");
      const now = Date.now() - t0;
      if (x.read && !read) read = now;
      if (x.result && !shown) { shown = now; barWhileShown = x.bar; }
      if (x.done && !frontierDone) frontierDone = now;
      if (x.settled && x.result && x.done) break;
      await Bun.sleep(50);
    }
    const bar = await p.ev<string>("document.getElementById('busy')?.textContent ?? ''");
    const fits = await p.ev<boolean>("!!document.getElementById('fits-as-is')");
    check(`fit, CPU slowed 6 times: ${name}'s plan and card show within 3 s of the lift and no later than the frontier; no busy bar once they show, nor after${name === "wearable" ? "; it says it fits as it is" : ""}`,
      shown > 0 && shown - read < 3000 && (frontierDone === 0 || shown <= frontierDone) && barWhileShown === "" && bar === "" && (name !== "wearable" || fits),
      `read ${read} ms, card ${shown} ms, frontier done ${frontierDone} ms, bar when shown "${barWhileShown}", bar now "${bar}"`);
  }
  // switching starting points mid-plan leaves neither a stale bar nor stale results
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/fit/#sample:power-tracker`);
  await p.waitFor("/^Read /.test(document.getElementById('source-line')?.textContent ?? '')", 60000).catch(() => {});
  await p.ev("(() => { const s = document.getElementById('start'); s.value = 'sample:copper-iud'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
  await p.waitFor("document.body.dataset.settled && document.getElementById('result-bytes') && /copper-iud/.test(document.getElementById('source-line').textContent)", 60000).catch(() => {});
  await Bun.sleep(1500); // time for any late message from the old plan
  const after = await p.ev<{ bar: string; window: string; src: string }>("({ bar: document.getElementById('busy')?.textContent ?? '', window: document.getElementById('summary-line')?.textContent.slice(0, 18) ?? '', src: document.getElementById('source-line')?.textContent.slice(0, 40) ?? '' })");
  const copperStart = datedSpan(SAMPLES.find((x) => x.name === "copper-iud")!.model)!.start;
  check("fit, CPU slowed 6 times: switching from power-tracker to copper-iud mid-plan shows copper-iud's card and no stale bar", after.bar === "" && after.window.includes(copperStart) && /copper-iud/.test(after.src), JSON.stringify(after));
  await p.send("Emulation.setCPUThrottlingRate", { rate: 1 });
}

/* ---------------- 14. the December 2026 usability review: viewer, fit and import, site pages ---------------- */
{
  await p.viewport(390, 16);
  await reviewViewer({ p, base, check, out, shots });
  await p.viewport(390, 16);
  await reviewFitImport({ p, base, check, out, shots });
  await p.viewport(390, 16);
  await reviewSite({ p, base, check, out, shots, dist });
}

clearTimeout(overall);
p.close();
server.stop(true);
for (const d of readdirSync(out)) if (/^p\d+$/.test(d)) rmSync(join(out, d), { recursive: true, force: true }); // the browser profile
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
