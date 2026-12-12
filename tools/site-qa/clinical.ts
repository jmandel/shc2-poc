import { mkdtempSync } from "node:fs";
import assert from "node:assert/strict";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";

const server = serveSite();
const profile = mkdtempSync(".scratch/tmp/clinical-");
const page = await launch(profile);
const origin = "http://localhost:" + server.port;
try {
  await page.goto(origin + "/", 'document.querySelector("[data-card]")');
  const urls = await page.ev(
    'Object.fromEntries(Array.from(document.querySelectorAll("[data-card]"),e=>[e.dataset.card,e.querySelector(".scan-example").hash]))'
  );
  await page.goto(origin + "/view/?offline=bp-smbp", 'document.querySelector("#install-reader")');
  await page.ev('document.querySelector("#install-reader").click()');
  await page.waitFor('document.querySelector("#reader-ready")', 30000);
  await page.send("Network.clearBrowserCache");
  await page.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const before = page.requests.length;
  await page.ev("location.hash=" + JSON.stringify(urls["bp-smbp"]));
  await page.waitFor('document.querySelector(".clinical-checks")', 15000);
  await page.ev('document.querySelector(".clinical-checks summary").click()');
  await page.waitFor('document.querySelector(".clinical-checks li")', 30000);
  const report = await page.ev('document.querySelector(".clinical-checks").innerText');
  assert.match(report, /bp-smbp .*strict and open match/);
  assert.equal(await page.ev('document.querySelectorAll(".clinical-checks li").length'), 9);
  assert.deepEqual(
    page.requests.slice(before).filter((s) => s.startsWith("http")),
    []
  );
  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await page.goto(
    origin + "/view/" + urls.link,
    'document.body.innerText.includes("This card carries a link only")',
    18000
  );
  assert.equal(await page.ev('document.querySelector(".clinical-checks")'), null);
  console.log("BP matched among nine local definitions offline. Link-only scan skipped clinical checks.");
} catch (error) {
  console.log(page.logs.slice(-3), page.failures, await page.ev("document.body.innerText.slice(0,900)"));
  throw error;
} finally {
  page.close();
  server.stop();
}
