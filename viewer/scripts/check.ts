#!/usr/bin/env bun
/**
 * check.ts — load every sample in headless Chromium at phone sizes and report
 * console errors, horizontal overflow and clipped elements; write screenshots.
 *
 *   bun scripts/check.ts <outdir> [samples,comma,separated] [sizes like 390x16,320x24,1280x16]
 *
 * Serves the built site (bun site/build.ts) on a random localhost port under /shc2-poc/, as published,
 * and opens the viewer at /shc2-poc/view/. Each (font size) gets its own
 * Chromium (default font size is a launch flag). Fails fast: 60 s per page
 * load, 6 min overall.
 */
import { SAMPLES } from "../src/generated/samples.ts";
import { PREFIX, serveSite } from "../../site/shared/scripts/serve.ts";

const [outdir = "shots", only, sizesArg = "390x16,320x24"] = process.argv.slice(2);
const names = only ? only.split(",") : SAMPLES.map((s) => s.name);
const sizes = sizesArg.split(",").map((s) => { const [w, f] = s.split("x").map(Number); return { w, f }; });
await Bun.$`mkdir -p ${outdir}`;

const server = serveSite(0);
const site = `http://localhost:${server.port}${PREFIX}`;
const base = `${site}view/`;
const overall = setTimeout(() => { console.error("OVERALL TIMEOUT"); process.exit(3); }, 6 * 60_000);

const results: any[] = [];
for (const fontPx of [...new Set(sizes.map((s) => s.f))]) {
  const port = 9400 + Math.floor(Math.random() * 500);
  const chrome = Bun.spawn(["/usr/bin/chromium", "--headless", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`,
    `--user-data-dir=${outdir}/profile-${port}`, `--blink-settings=defaultFontSize=${fontPx}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let t: any;
  for (let i = 0; i < 50 && !t; i++) { await Bun.sleep(200); try { t = (await (await fetch(`http://localhost:${port}/json`)).json()).find((x: any) => x.type === "page"); } catch {} }
  if (!t) { console.error("chromium did not start"); process.exit(2); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pending = new Map<number, (v: any) => void>(); let logs: string[] = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data as string);
    if (d.id) pending.get(d.id)?.(d);
    else if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text));
    else if (d.method === "Runtime.consoleAPICalled" && (d.params.type === "error" || d.params.type === "warning")) logs.push(`CONSOLE ${d.params.type} ` + d.params.args.map((a: any) => a.value ?? a.description).join(" "));
    else if (d.method === "Log.entryAdded" && (d.params.entry.level === "error" || d.params.entry.level === "warning")) logs.push("LOG " + d.params.entry.text + " " + (d.params.entry.url ?? ""));
    else if (d.method === "Network.requestWillBeSent") requests.push(d.params.request.url);
  };
  let requests: string[] = [];
  const send = (method: string, params: object = {}) => new Promise<any>((r, j) => { const my = ++id; const to = setTimeout(() => j(new Error("CDP timeout " + method)), 60_000); pending.set(my, (v) => { clearTimeout(to); r(v); }); ws.send(JSON.stringify({ id: my, method, params })); });
  const ev = async (expression: string) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable"); await send("Network.enable");

  for (const { w } of sizes.filter((s) => s.f === fontPx)) {
    for (const name of names) {
      logs = []; requests = [];
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 700 });
      await send("Page.navigate", { url: "about:blank" });
      await send("Page.navigate", { url: `${base}#sample=${name}` });
      for (let i = 0; i < 50; i++) { await Bun.sleep(200); if (await ev("!!document.querySelector('#summary') || !!document.querySelector('.error')")) break; }
      await Bun.sleep(400);
      // open every <details> so overflow checks cover the fertility charts too, then let charts draw
      await ev("document.querySelectorAll('details').forEach(d => d.open = true)");
      await Bun.sleep(400);
      const o: any = { name, w, fontPx };
      o.error = await ev("document.querySelector('.error')?.textContent ?? null");
      o.overflow = await ev("document.documentElement.scrollWidth - document.documentElement.clientWidth");
      o.wide = await ev(`[...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > document.documentElement.clientWidth + 0.5; }).slice(0, 6).map(e => e.tagName + '.' + (e.className?.baseVal ?? e.className) + ' ' + (e.textContent || '').slice(0, 40))`);
      // text that is cut off inside a box (scrollWidth > clientWidth with hidden overflow)
      o.clipped = await ev(`[...document.querySelectorAll('main *')].filter(e => { const cs = getComputedStyle(e); return (cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis') && e.scrollWidth > e.clientWidth + 1; }).slice(0, 6).map(e => e.tagName + ' ' + (e.textContent || '').slice(0, 40))`);
      // SVG text running past the SVG's own width
      o.svgTextOut = await ev(`[...document.querySelectorAll('svg text')].filter(t => { const s = t.ownerSVGElement.getBoundingClientRect(); const r = t.getBoundingClientRect(); return r.right > s.right + 1 || r.left < s.left - 1; }).slice(0, 6).map(t => t.textContent)`);
      o.sections = await ev("[...document.querySelectorAll('main section')].map(s => s.id)");
      o.external = requests.filter((u) => !u.startsWith(site) && !u.startsWith("data:") && u !== "about:blank");
      o.logs = logs;
      // dense day panel check: open one day
      o.dayPanel = await ev(`(() => { const c = document.querySelector('.cal [data-i]'); if (!c) return 'no cells'; c.dispatchEvent(new MouseEvent('click', { bubbles: true })); const p = document.getElementById('day'); const ok = !p.hidden && p.querySelector('h2')?.textContent; p.querySelector('[data-dp=close]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return ok || 'not shown'; })()`);
      results.push(o);
      const h = await ev("document.documentElement.scrollHeight");
      const tag = `${name}-${w}-${fontPx}`;
      for (let y = 0, i = 0; y < h; y += 2000, i++) {
        const s = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y, width: w, height: Math.min(2000, h - y), scale: 1 } });
        await Bun.write(`${outdir}/${tag}-${i}.png`, Buffer.from(s.result.data, "base64"));
      }
      const bad = o.error || o.overflow > 0 || o.wide.length || o.clipped.length || o.svgTextOut.length || o.logs.length || o.external.length;
      console.log(`${bad ? "FAIL" : "ok  "} ${tag} overflow=${o.overflow} sections=${o.sections.join(",")} day=${o.dayPanel}${bad ? "\n   " + JSON.stringify({ error: o.error, wide: o.wide, clipped: o.clipped, svgTextOut: o.svgTextOut, logs: o.logs, external: o.external }) : ""}`);
    }
  }
  ws.close(); chrome.kill();
  await Bun.$`rm -rf ${outdir}/profile-${port}`.quiet().nothrow();
}
clearTimeout(overall);
server.stop(true);
const failed = results.filter((o) => o.error || o.overflow > 0 || o.wide.length || o.clipped.length || o.svgTextOut.length || o.logs.length || o.external.length);
console.log(`${results.length - failed.length}/${results.length} page loads clean`);
process.exit(failed.length ? 1 : 0);
