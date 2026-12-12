import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { examples } from "../../web/pages/explore/data.ts";
import { cardBytesFromText } from "../../src/transport.ts";
import { decodeLocalMerkle } from "../../src/merkle-local.ts";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";

const server = serveSite();
const profile = mkdtempSync(".scratch/tmp/explorer-");
const page = await launch(profile);
const ready = 'document.querySelector(".size-readout, .record-output button")';
async function check() {
  await page.waitFor(ready, 60000);
  const text = await page.ev('document.querySelector(".record-output").innerText');
  assert.match(text, /Base alone takes/);
  assert.ok(await page.ev("document.documentElement.scrollWidth <= innerWidth"));
  return text.split("\n")[0];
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
  assert.equal(await check(), "416 B");
  await page.shot(profile + "/desktop.png", { viewport: true });
  await page.viewport(375, 16);
  await page.shot(profile + "/mobile.png", { full: true });
  console.log("series", await select("series"));
  for (const [count, expected] of [
    [566, "1,219 B"],
    [567, "1,223 B"],
  ] as const) {
    await page.ev(
      '(()=>{const el=document.querySelector("input[type=range]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' +
        count +
        ');el.dispatchEvent(new Event("input",{bubbles:true}))})()'
    );
    await page.waitFor('document.querySelector(".record-output [role=status]")');
    assert.equal(await check(), expected);
    assert.match(
      await page.ev('document.querySelector(".record-output").innerText'),
      count === 567 ? /4 bytes over budget/ : /0 bytes left/
    );
  }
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
  await page.waitFor('document.querySelector(".record-output [role=status]")');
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
