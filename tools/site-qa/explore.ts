import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { examples, pressureSeries } from "../../web/pages/explore/data.ts";
import { cardBytesFromText } from "../../src/transport.ts";
import { capacity, versionFor } from "../../web/site/shared/qrfit.ts";
import { decodeLocalMerkle, encodeLocalMerkle } from "../../src/merkle-local.ts";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";

const server = serveSite();
const profile = mkdtempSync(".scratch/tmp/explorer-");
const page = await launch(profile);
const ready = 'document.querySelector(".size-readout, .record-output [role=alert]")';
const budget = capacity(25, "viewer");
const number = (n: number) => n.toLocaleString("en-US");
async function check() {
  await page.waitFor(ready, 60000);
  const text = await page.ev('document.querySelector(".record-output").innerText');
  const index = await page.ev<number>('Array.from(document.querySelectorAll(".choose-record button")).findIndex(b => b.getAttribute("aria-pressed") === "true")');
  const json = await page.ev<string>('document.querySelector(".record-details pre")?.textContent');
  assert.ok(json, text);
  const type = examples[index]![0];
  const size = (await encodeLocalMerkle(json, type)).cardRaw.length;
  const base = (await encodeLocalMerkle(json)).cardRaw.length;
  const version = versionFor(size, "viewer");
  const expected = [number(size) + " B", version ? "V" + version + "-L" : "Over V40"];
  assert.deepEqual(await page.ev('Array.from(document.querySelectorAll(".size-readout strong"), e => e.textContent)'), expected);
  if (await page.ev("innerWidth < 640")) {
    assert.deepEqual(await page.ev('Array.from(document.querySelector(".mobile-fit a").children, e => e.innerText)'),
      [...expected, number(Math.abs(budget - size)) + " B " + (size > budget ? "over" : "left") + " ↓"]);
  }
  assert.ok(text.includes("Base alone takes " + number(base) + " bytes"), text);
  assert.ok(text.includes(number(Math.abs(budget - size)) + " bytes " + (size > budget ? "over budget" : "left")), text);
  assert.ok(await page.ev("document.documentElement.scrollWidth <= innerWidth"));
  return size;
}
async function select(name: string) {
  await page.ev(
    '(()=>{const el=document.querySelector(".record-input select");el.value=' +
      JSON.stringify(name) +
      ';el.dispatchEvent(new Event("change",{bubbles:true}))})()'
  );
  await Bun.sleep(60);
  return check();
}
try {
  await page.viewport(1200, 16);
  await page.goto(
    "http://localhost:" + server.port + "/",
    'document.querySelector(".gallery img")?.naturalWidth'
  );
  for (const width of [1200, 375]) {
    await page.viewport(width, 16);
    await page.shot(profile + "/gallery-" + width + ".png", { full: true });
    for (const expected of [...examples.map((x) => x[0]), "link", "hybrid"]) {
      const slide = await page.ev(
        '(()=>{const el=document.querySelector("[data-card]:not([hidden])");return [el.dataset.card,el.querySelector(".scan-example").href,document.documentElement.scrollWidth <= innerWidth]})()'
      );
      assert.equal(slide[0], expected);
      assert.ok(slide[2], expected);
      if (width === 1200) {
        const doc = JSON.parse((await decodeLocalMerkle(cardBytesFromText(slide[1]))).text);
        assert.equal(!!doc.bundle, expected !== "link");
        assert.equal(!!doc.shlink, ["link", "hybrid", "insurance-card"].includes(expected));
      }
      await page.ev('document.querySelector(".gallery-nav button:last-child").click()');
    }
  }
  await page.viewport(1200, 16);
  await page.ev('document.querySelector("[data-card]:not([hidden]) .gallery-links a").click()');
  await page.waitFor(ready, 30000);
  console.log("Blood pressure", await check());
  await page.shot(profile + "/desktop.png", { viewport: true });
  await page.viewport(375, 16);
  await page.shot(profile + "/mobile.png", { full: true });
  console.log("series", await select("series"));
  // Keep a fitting and an overflowing endpoint. This finds one adjacent
  // crossing even when compressed sizes do not increase monotonically.
  const sizeAt = async (count: number) =>
    (await encodeLocalMerkle(pressureSeries(count), "bp-smbp")).cardRaw.length;
  let [fits, over] = await page.ev<[number, number]>('(()=>{const input=document.querySelector("#readings");return [+input.min,+input.max]})()');
  assert.ok((await sizeAt(fits)) <= budget && (await sizeAt(over)) > budget);
  while (over - fits > 1) {
    const count = Math.floor((fits + over) / 2);
    if ((await sizeAt(count)) <= budget) fits = count;
    else over = count;
  }
  for (const count of [fits, over]) {
    await page.ev(
      '(()=>{const el=document.querySelector("#readings");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' +
        count +
        ');el.dispatchEvent(new Event("input",{bubbles:true}))})()'
    );
    await page.waitFor('document.querySelector(".bp-plot b")?.textContent === "' + count + ' readings"', 60000);
    assert.equal(await check(), await sizeAt(count));
  }
  console.log("Adjacent V25-L crossing", fits, over);
  for (const [i, [type, , sample, , ...others]] of examples.entries()) {
    if (i) await page.ev('document.querySelectorAll(".choose-record button")[' + i + "].click()");
    else await select(sample);
    await Bun.sleep(60);
    console.log(type, sample, await check());
    for (const name of others) console.log(type, name, await select(name));
  }
  await page.ev('document.querySelector(".choose-record button").click()');
  await Bun.sleep(80);
  await check();
  await page.ev('document.querySelector("input[type=range]").focus()');
  await page.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "ArrowRight",
    code: "ArrowRight",
    windowsVirtualKeyCode: 39,
  });
  await page.waitFor('document.querySelector(".record-output").innerText.includes("Edited ")', 60000);
  await check();
  assert.match(
    await page.ev('document.querySelector(".record-output").innerText'),
    /Edited .* coding arrays/
  );
  assert.ok(await page.ev('document.querySelector(".record-details ol li") !== null'));
  assert.deepEqual(page.logs, []);
  assert.deepEqual(page.failures, []);
  console.log("Checked all examples. Screenshots in", profile);
} finally {
  page.close();
  server.stop();
}
