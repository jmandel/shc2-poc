#!/usr/bin/env bun
/** states.ts — screenshots of the non-sample states: landing, bad sample, shc2:, day panel, pasted Bundle, desktop width. */
import { SAMPLES } from "../src/generated/samples.ts";
import { CARDS } from "../src/generated/cards.ts";
import { PREFIX, serveSite } from "../../site/shared/scripts/serve.ts";
const outdir = process.argv[2] ?? "states";
await Bun.$`mkdir -p ${outdir}`;
// The built site (bun site/build.ts), served as published; the viewer is at /shc2-poc/view/.
const server = serveSite(0);
const base = `http://localhost:${server.port}${PREFIX}view/`;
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
await go("#shc2:/0012345678"); await shot("card-unregistered-or-damaged", 390);
const card = CARDS.find((s) => s.name === "copper-iud")!.card;
await go("#shc2:/" + card); await shot("card-copper-390", 390);
await go("#shc2:/" + card.slice(0, card.length - 340)); await shot("card-truncated", 390);
await go("#shc2:/" + card.slice(0, card.length - 1)); await shot("card-cut-mid-block", 390);
await go("#sample=power-tracker");
await ev(`document.querySelector('.cal [data-i="150"]').dispatchEvent(new MouseEvent('click', {bubbles: true}))`); await Bun.sleep(300);
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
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
// the QR section of a sample page at both phone sizes, and of a page opened from a card at 320/24
for (const [hash, w, f] of [["#sample=minimal", 390, 16], ["#sample=minimal", 320, 24], ["#shc2:/" + card, 320, 24]] as const) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: "about:blank" }); await send("Page.navigate", { url: base + hash }); await Bun.sleep(1500);
  await ev(`document.documentElement.style.fontSize = "${f}px"`); await Bun.sleep(300);
  const box = JSON.parse(await ev("JSON.stringify((r => ({x: 0, y: r.top + scrollY - 10, width: " + w + ", height: Math.min(r.height + 20, 2500)}))(document.querySelector('#card').getBoundingClientRect()))"));
  const s2 = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { ...box, scale: 1 } });
  const tag = `qr-section-${hash.startsWith("#shc2") ? "card" : "sample"}-${w}-${f}`;
  await Bun.write(`${outdir}/${tag}.png`, Buffer.from(s2.result.data, "base64"));
  console.log(tag, "overflow", await ev("document.documentElement.scrollWidth - document.documentElement.clientWidth"), "alt:", await ev("document.querySelector('#card .qr')?.getAttribute('aria-label')"));
}
console.log("logs:", logs);
ws.close(); chrome.kill(); server.stop(true); await Bun.$`rm -rf ${outdir}/profile`.quiet().nothrow(); process.exit(0);
