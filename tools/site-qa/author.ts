import { mkdtempSync } from "node:fs";
import assert from "node:assert/strict";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";
import { profiles, proposeClosure, type Bundle } from "../../src/card-shape.ts";
import core from "../cards/example/core.json";
import doses from "../cards/example/doses.json";

const server = serveSite();
const page = await launch(mkdtempSync(".scratch/tmp/author-"));
const click = (label: string) =>
  page.ev(
    'Array.from(document.querySelectorAll("button")).find(b=>b.textContent===' +
      JSON.stringify(label) +
      ").click()",
  );
try {
  await page.goto("http://localhost:" + server.port + "/author/", 'document.querySelector("textarea")');
  for (const [sample, verdict] of [
    ["Four doses", "Strict and open match · Base · 185 bytes"],
    ["Local additions", "Open match only · Base · 209 bytes"],
    ["Unknown date", "Neither mode matches"],
    ["Childhood history", "Open match only · Base · 711 bytes"],
  ]) {
    await click(sample);
    await click(sample === "Four doses" ? "Draft closure" : "Test definition");
    await page.waitFor('document.querySelector(".verdict,[role=alert]")', 30000);
    const text = await page.ev('document.querySelector(".verdict,[role=alert]").innerText');
    console.log(sample, text.split("\n")[0]);
    assert.ok(text.startsWith(verdict), text);
    const shape = { ...core, closure: proposeClosure([doses as Bundle]) };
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
}
