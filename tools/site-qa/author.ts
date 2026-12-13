import { mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";
import { profiles, draftShape } from "../../src/card-shape.ts";
import core from "../cards/example/core.json";
import { original, records, sampleText } from "../cards/example/records.ts";
import { encodeLocalMerkle } from "../../src/merkle-local.ts";
import { cardBytesFromText, qrVersionForBytes } from "../../src/transport.ts";

const server = serveSite();
const profile = mkdtempSync(".scratch/tmp/author-");
const page = await launch(profile);
const click = (label: string) =>
  page.ev(
    'Array.from(document.querySelectorAll("button")).find(b=>b.textContent===' +
      JSON.stringify(label) +
      ").click()",
  );
try {
  await page.goto("http://localhost:" + server.port + "/author/", 'document.querySelector("textarea")');
  const shape = draftShape(core, [original]);
  const verdicts = {
    strict: "Strict and open match",
    open: "Open match only",
    generic: "Neither mode matches",
    second: "Open match only",
  };
  for (const [id, sample, bundle] of records) {
    await click(sample);
    await click(id === "strict" ? "Draft closure" : "Test definition");
    await page.waitFor('document.querySelector(".verdict,[role=alert]")', 30000);
    const text = await page.ev('document.querySelector(".verdict,[role=alert]").innerText');
    console.log(sample, text.split("\n")[0]);
    assert.equal(await page.ev('document.querySelector(".verdict b")?.innerText'), verdicts[id], text);
    assert.ok(text.includes("Recognized from"), text);
    const hash = await page.ev(`document.querySelector(".verdict a[href*='view/']")?.hash`);
    if (id === "generic") {
      assert.ok(!hash && text.includes("Stop specialty issuance"), text);
    } else {
      const { cardRaw } = await encodeLocalMerkle('{"bundle":' + sampleText(bundle) + "}", null);
      assert.deepEqual(cardBytesFromText(hash), cardRaw);
      assert.ok(text.includes(`Base · ${cardRaw.length} bytes unsigned · V${qrVersionForBytes(cardRaw.length)}-L`), text);
    }
    assert.deepEqual(
      await page.ev(
        'Object.fromEntries(Array.from(document.querySelectorAll(".author a[download]"),a=>[a.download.split(".")[0],JSON.parse(decodeURIComponent(a.href.split(",")[1]))]))',
      ),
      { shape, ...profiles(shape) },
    );
    await page.viewport(375, 16);
    assert.ok(await page.ev("document.documentElement.scrollWidth <= innerWidth"));
  }
  assert.deepEqual(page.logs, []);
} catch (e) {
  console.log(page.logs.slice(-2), page.failures);
  throw e;
} finally {
  page.close();
  server.stop();
  rmSync(profile, { recursive: true, force: true });
}
