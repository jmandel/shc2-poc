// Run after a site build. No external services or patient data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCardInline } from "../../src/auth.ts";
import { parseEnvelope } from "../../src/card.ts";
import { decodeLocalMerkle } from "../../src/merkle-local.ts";
import { cardBytesFromText } from "../../src/transport.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import { DEMO_ISSUER_URL } from "../../web/core/compose/presets.ts";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";

const server = process.env.SITE ? undefined : serveSite();
const base = process.env.SITE ?? "http://localhost:" + server!.port + "/";
const profile = mkdtempSync(join(tmpdir(), "issuer-cdp-"));
const page = await launch(profile);
const ev = page.ev;
const select = (id: string, value: string) =>
  ev(
    `(()=>{const el=document.getElementById("${id}");el.value="${value}";el.dispatchEvent(new Event("change",{bubbles:true}));})()`,
  );
const wait = (expr: string) => page.waitFor(expr, 60000);
const click = (css: string) => ev(`document.querySelector('${css}').click()`);
const ready = () => wait('document.getElementById("open-viewer-btn")');
const text = (id: string) => ev<string>(`document.getElementById("${id}").innerText`);
const network = (offline: boolean) =>
  page.send("Network.emulateNetworkConditions", {
    offline,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
try {
  await page.viewport(375, 16, 840);
  // Simulate one stalled validation without waiting through the real timeout.
  const { identifier } = await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
    const setTimer=window.setTimeout;
    let stall=true;
    window.setTimeout=(f,d,...args)=>setTimer(f,stall&&d===90000?150:d,...args);
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(...args){
      if(stall&&args[0]?.selection){stall=false;return;}
      return post.apply(this,args);
    };`,
  });
  await page.goto(base + "compose/?codec=cycle-log&sample=copper-iud");
  await wait('document.getElementById("json-error")?.innerText.includes("timed out")');
  await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await click("#json-error button:first-of-type");
  await ready();
  console.log("Validation timeout and restart passed");
  await click("#stream-costs summary");
  await select("cost-grouping", "path");
  assert.match(await text("stream-costs"), /framing and rounding/i);
  assert.match(await text("qr-boundary"), /V\d+-L/);
  await select("issuer-order", "resource-index");
  await wait('document.getElementById("ordering-receipt")');
  await select("issuer-recipe", "1");
  await wait('document.body.innerText.includes("Reassessed after thinning")');
  await click("#compare-selection");
  await wait('document.getElementById("selection-sizes")?.innerText.includes("Thinned")');
  const sizes = await text("selection-sizes");
  assert.match(sizes, /Source[\s\S]*Ordered[\s\S]*Thinned/);
  console.log(sizes);
  assert.ok(await ev("document.documentElement.scrollWidth<=375"));
  await click("#json-summary");
  await ev(`(()=>{
    const el=document.getElementById("json-editor"), b=JSON.parse(el.value);
    b.entry[0].resource.text={status:"additional",div:"<div>"+"x".repeat(1024)+"</div>"};
    b.entry.find(e=>e.resource.resourceType==="Observation").resource.code.coding=Array.from({length:5},(_,i)=>({system:"urn:local",code:String(i)}));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,JSON.stringify(b));
    el.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
  await wait('document.getElementById("compact-guidance")');
  assert.match(await text("compact-guidance"), /five or more codings/);
  assert.match(await text("compact-guidance"), /Narratives/);
  assert.equal(await ev('document.getElementById("issuer-order").value'), "");
  assert.equal(await ev('document.getElementById("issuer-recipe").value'), "");
  await select("card-mode", "strict");
  await wait('document.getElementById("json-error") && !document.getElementById("open-viewer-btn")');
  await select("card-mode", "open");
  await ready();
  console.log("Guidance, consent reset, strict refusal and open acceptance passed");
  // Test every handoff on a strict record, then add an incompressible note.
  await page.goto(base + "compose/?codec=bp-smbp&sample=minimal-7d");
  await ready();
  await select("card-mode", "strict");
  await ready();
  await click('input[value="signed-es384"]');
  const jwks = await Bun.file("web/dist/.well-known/jwks.json").json();
  const outputLink = () => ev<string>('document.getElementById("open-viewer-btn").href');
  const checkSigned = async () => {
    await ready();
    const bytes = cardBytesFromText(await outputLink());
    const auth = await verifyCardInline(bytes, { jwks, jwksIssuer: DEMO_ISSUER_URL });
    assert.equal(auth.status, "ok");
    assert.equal(auth.algName, "ES384");
    const source = await ev<string>('document.getElementById("json-editor").value');
    const decoded = await decodeLocalMerkle(parseEnvelope(bytes).inner.input);
    assert.deepEqual(diffLex(parseLex('{"bundle":' + source + "}"), parseLex(decoded.text)), []);
    assert.match(await text("shape-result"), /Matches both/);
    return bytes.length;
  };
  const initial = await checkSigned();
  await click("#json-summary");
  await ev(`(()=>{
    const el=document.getElementById("json-editor"), b=JSON.parse(el.value);
    let seed=123;
    const content=Array.from({length:8192},()=>String.fromCharCode(65+((seed=(seed*16807)%2147483647)%26))).join("");
    b.entry.find(e=>e.resource.resourceType==="Observation").resource.note=[{text:content}];
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,JSON.stringify(b));
    el.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
  await wait('document.querySelector("#fit-options")');
  const large = await checkSigned();
  assert.ok(large > 3000);
  assert.equal(await ev('document.querySelector("#copy-digits-btn").disabled'), true);
  const before = await outputLink();
  await ev(`(()=>{
    const el=document.querySelector(".headroom-title select");
    el.value="40";
    el.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  assert.equal(await outputLink(), before);
  assert.match(await text("fit-options"), /complete card/);
  console.log("Signed strict BP before and after note", initial, large, "bytes. Identical after retargeting");
  await page.goto(base + "compose/?codec=ips-full");
  await ready();
  await select("merkle-manifest-select", "ips-eu");
  await wait(
    'document.getElementById("open-viewer-btn") && document.querySelector("a[href*=\'offline=ips-eu\']")',
  );
  const hash = await ev('document.getElementById("open-viewer-btn").hash');
  await page.send("Storage.clearDataForOrigin", {
    origin: new URL(base).origin,
    storageTypes: "indexeddb,cache_storage",
  });
  for (const stale of [true, false]) {
    const { identifier } = await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
      const original=window.fetch;
      window.fetch=async (...args)=>{
        const url=String(args[0]?.url??args[0]);
        const response=await original(...args);
        if (${stale} ? url.includes("shc2-merkle-decode.wasm") : (url.includes("shc2-packs/") || url.includes("/packs/"))) {
          const bytes=new Uint8Array(await response.arrayBuffer());
          bytes[0]^=1;
          return new Response(bytes);
        }
        return response;
      };`,
    });
    await page.goto(base + "view/?offline=bp-smbp");
    await wait('document.getElementById("install-reader")');
    await click("#install-reader");
    await wait('document.querySelector(".offline-reader [role=alert]")');
    const error = await ev('document.querySelector(".offline-reader [role=alert]").innerText');
    assert.match(error, /digest|SHA-256|hash/i);
    assert.ok(!(await ev('!!document.getElementById("reader-ready")')));
    await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    console.log(stale ? "Wrong decoder rejected" : "Corrupt Pack rejected");
  }
  // Exercise the reader with a cold browser cache and slower main thread.
  // This does not model physical phone memory or simulate camera capture.
  await page.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  for (const name of ["ips-full", "ips-eu"]) {
    await page.send("Network.clearBrowserCache");
    await page.goto(base + "view/?offline=" + name);
    await wait('document.getElementById("install-reader")');
    const start = performance.now();
    await click("#install-reader");
    await wait('document.getElementById("reader-ready")');
    console.log(name, "cold installation ms", Math.round(performance.now() - start));
    const summary = await text("reader-ready");
    assert.ok(summary.includes("ips-full"));
    assert.equal(summary.includes("ips-eu"), name === "ips-eu");
    await page.send("Network.clearBrowserCache");
    await network(true);
    const n = page.requests.length;
    for (let attempt = 0; attempt < (name === "ips-full" ? 1 : 3); attempt++) {
      if (attempt) {
        await ev('location.hash=""');
        await wait('!document.getElementById("pivot-compose")');
      }
      const scan = performance.now();
      await ev("location.hash=" + JSON.stringify(hash));
      await wait(
        name === "ips-full"
          ? 'document.body.innerText.includes("Pack unavailable offline")'
          : 'document.getElementById("pivot-compose")',
      );
      console.log(name, "offline result ms", Math.round(performance.now() - scan));
    }
    // Browser-local worker blobs can appear as requests in Chromium's CDP log.
    const localBlob = "blob:" + new URL(base).origin + "/";
    assert.deepEqual(page.requests.slice(n).filter(url => !url.startsWith(localBlob)), []);
    console.log(name, name === "ips-full" ? "missing Pack" : "decoded", "without network requests");
    await network(false);
  }
  assert.deepEqual(page.logs, []);
  assert.deepEqual(page.failures, []);
} catch (e) {
  console.error(
    page.logs.slice(-3),
    page.failures.slice(-3),
    await ev("document.body.innerText.slice(-600)"),
  );
  throw e;
} finally {
  page.close();
  server?.stop(true);
  rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
}
