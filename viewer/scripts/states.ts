#!/usr/bin/env bun
/** states.ts — screenshots of the non-sample states: landing, bad sample, shc2:, day panel, pasted Bundle, desktop width. */
import { SAMPLES } from "../src/generated/samples.ts";
const outdir = process.argv[2] ?? "states";
await Bun.$`mkdir -p ${outdir}`;
const dist = `${import.meta.dir}/../dist`;
const server = Bun.serve({ port: 0, fetch(req) { const p = new URL(req.url).pathname; const f = Bun.file(dist + (p === "/" ? "/index.html" : p)); return f.size ? new Response(f) : new Response("nf", { status: 404 }); } });
const base = `http://localhost:${server.port}/`;
setTimeout(() => { console.error("TIMEOUT"); process.exit(3); }, 120_000);
const port = 9400 + Math.floor(Math.random() * 500);
const chrome = Bun.spawn(["/usr/bin/chromium", "--headless", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${outdir}/profile`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
let t: any; for (let i = 0; i < 50 && !t; i++) { await Bun.sleep(200); try { t = (await (await fetch(`http://localhost:${port}/json`)).json()).find((x: any) => x.type === "page"); } catch {} }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map<number, any>(); const logs: string[] = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data as string); if (d.id) pend.get(d.id)?.(d); else if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + d.params.exceptionDetails.exception?.description); else if (d.method === "Log.entryAdded" && d.params.entry.level === "error") logs.push("LOG " + d.params.entry.text); };
const send = (method: string, params: object = {}) => new Promise<any>((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (e: string) => (await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable");
const shot = async (name: string, w: number, full = true) => {
  const h = full ? Math.min(await ev("document.documentElement.scrollHeight"), 3000) : 900;
  const s = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: full, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
  await Bun.write(`${outdir}/${name}.png`, Buffer.from(s.result.data, "base64"));
  console.log(name, "overflow", await ev("document.documentElement.scrollWidth - document.documentElement.clientWidth"), "text:", (await ev("document.querySelector('main').innerText"))?.slice(0, 160).replace(/\n/g, " | "));
};
const go = async (hash: string, w = 390) => {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 700 });
  await send("Page.navigate", { url: "about:blank" }); await send("Page.navigate", { url: base + hash }); await Bun.sleep(1500);
};
await go(""); await shot("landing", 390);
await go("#sample=nope"); await shot("bad-sample", 390);
await go("#shc2:/0012345678"); await shot("shc2", 390);
await go("#sample=power-tracker");
await ev(`document.querySelector('.cal [data-i="150"]').dispatchEvent(new MouseEvent('click', {bubbles: true}))`); await Bun.sleep(300);
const s1 = await send("Page.captureScreenshot", { format: "png" }); await Bun.write(`${outdir}/day-panel.png`, Buffer.from(s1.result.data, "base64"));
console.log("day panel:", (await ev("document.getElementById('day').innerText")).replace(/\n/g, " | "));
// paste flow: take the minimal sample JSON, put it in the textarea, click Show
const min = new TextDecoder().decode(Bun.gunzipSync(Buffer.from(SAMPLES.find((s) => s.name === "minimal")!.gz, "base64")));
await go("");
await ev(`document.getElementById('paste').value = ${JSON.stringify(min)}; document.getElementById('show').click()`); await Bun.sleep(800);
await shot("pasted-minimal", 390, false);
await ev(`document.getElementById('paste').value = '{"resourceType":"Patient"}'; document.getElementById('show').click()`); await Bun.sleep(500);
await shot("pasted-not-bundle", 390, false);
await go("#sample=copper-iud", 1280); await shot("desktop-copper", 1280);
console.log("logs:", logs);
ws.close(); chrome.kill(); server.stop(true); await Bun.$`rm -rf ${outdir}/profile`.quiet().nothrow(); process.exit(0);
