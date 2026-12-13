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
  // The candidate check completes before disclosure and should only consider BP.
  await page.waitFor('document.querySelector(".clinical-checks")?.textContent.includes("Strict")', 30000);
  assert.equal(await page.ev('document.querySelector(".clinical-checks").ariaExpanded'), "false");
  await page.ev('document.querySelector(".clinical-checks").click()');
  await page.waitFor('document.querySelector("#profile-results li")');
  const report = await page.ev('document.querySelector("#profile-results").innerText');
  assert.match(report, /bp-smbp .*strict and open match/);
  assert.match(report, /Recognized from.*Observation/);
  assert.equal(await page.ev('document.querySelectorAll("#profile-results li").length'), 1);
  assert.equal(await page.ev('document.querySelector("#profile-results li a").hash'), "#bp-smbp");

  // Opening Protocol alone never triggers an exhaustive pass.
  await page.ev('document.querySelector(".wire-toggle").click()');
  await page.waitFor('document.querySelector(".cc-all button")');
  assert.equal(await page.ev('document.querySelector(".cc-all li")'), null);
  await page.ev('document.querySelector(".cc-all button").click()');
  await page.waitFor('document.querySelectorAll(".cc-all li").length === 9', 60000);
  const targets: string[] = await page.ev('Array.from(document.querySelectorAll(".cc-all li a"), a => a.href)');
  assert.equal(new Set(targets).size, 9);
  assert.equal(await page.ev('document.querySelectorAll(".cc-all [data-match=strict]").length'), 1);
  assert.equal(await page.ev('document.querySelectorAll("#profile-results li").length'), 1);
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
  assert.equal(await page.ev('document.querySelector(".cc-all")'), null);
  await page.goto(origin + "/profiles/", 'document.querySelector("#shapes li[id]")');
  const anchors = await page.ev('Array.from(document.querySelectorAll("#shapes li[id]"), r => location.href + "#" + r.id)');
  assert.deepEqual(targets.sort(), anchors.sort());
  assert.ok(await page.ev(`Array.from(document.querySelectorAll("#shapes li[id]")).every(row =>
    ["open","strict"].every(mode => Array.from(row.querySelectorAll("a")).some(link =>
      link.pathname === "/StructureDefinition/card-" + row.id + "-" + mode + ".json")))`));
  console.log("BP matched offline. All nine profiles ran on request and linked to their definitions. Link-only scan skipped checks.");
} catch (error) {
  console.log(page.logs.slice(-3), page.failures, await page.ev("document.body.innerText.slice(0,900)"));
  throw error;
} finally {
  page.close();
  server.stop();
}
