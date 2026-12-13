// Run against the built site. Exercise each reader mode without retrieving a Health Link.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog } from "../../src/pack-catalog.ts";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";

const server = serveSite();
const profile = mkdtempSync(join(tmpdir(), "record-"));
const page = await launch(profile);
const { ev, waitFor } = page;
const families = [
  "bp-smbp",
  "ips-full",
  "insurance-card",
  "growth-chart",
  "eye-exam",
  "vision-rx",
  "dental-chart",
  "cycle-log",
  "ecg-strip",
  "cgm-agp",
  "fhir-generic",
  "fhir-generic/shlink-only",
];
const click = (selector: string) => ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
const fits = async (label: string) => {
  const over = await ev("document.documentElement.scrollWidth - innerWidth");
  assert.ok(over <= 1, label + " exceeds viewport by " + over);
};
// Compare the actual nodes as well as layout. Recreating the header loses disclosure state.
const headerSnapshot = () => ev(`(() => {
  const children = [...document.querySelector(".rec").children];
  const nodes = children.slice(0, children.indexOf(document.querySelector(".record-tools")));
  window.savedHeader ??= nodes;
  return {
    retained: nodes.every((node, i) => node === window.savedHeader[i]),
    markup: nodes.map(n => n.outerHTML),
    bounds: nodes.map(n => n.getBoundingClientRect().toJSON()),
    tabs: document.querySelector(".record-controls").getBoundingClientRect().top
  };
})()`);
try {
  for (const width of [320, 1280]) {
    await page.viewport(width, 16, 900);
    for (const name of families) {
      const source = "http://localhost:" + server.port + "/view/?qa=" + name + "#" + name;
      await page.goto(source, 'document.querySelector(".wire-toggle")', 30000);
      await waitFor('!document.querySelector(".clinical-checks")?.innerText.includes("Checking")');
      await fits(name);
      if (width === 320 && name === "ips-full") {
        const hash = await ev("location.hash");
        await click(".section-toggle");
        const last = await ev('document.querySelector(".ips-jump li:last-child a").dataset.jump');
        await click(".ips-jump li:last-child a");
        await waitFor(`document.getElementById(${JSON.stringify(last)}).contains(document.activeElement)`);
        assert.equal(await ev("location.hash"), hash);
        assert.equal(await ev('document.querySelector(".section-toggle").ariaExpanded'), "false");
        await ev("scrollTo(0,0)");
      }
      const heading = await ev('document.querySelector(".rec h1").innerText');
      assert.ok(heading.trim());
      await click(".wire-toggle");
      await waitFor('document.querySelector("#wire-report")');
      await fits(name + " protocol");
      const fields = await ev(
        'Array.from(document.querySelectorAll("#wire-report dd"), x=>parseInt(x.innerText.replaceAll(",","")))'
      );
      const total = await ev(
        'parseInt(document.querySelector("#wire-report strong").innerText.replace(/[^0-9]/g,""))'
      );
      assert.equal(fields[0] + fields[1] + fields[2], total);
      const pack = await ev('document.querySelector(".wire-pack a").hash.slice(1)');
      const digest = await ev('document.querySelector(".wire-pack code").innerText');
      assert.equal(
        pack === "a0-baseline" ? catalog.base : catalog.packs.find((p) => p.name === pack)?.hash,
        digest
      );
      if (!name.startsWith("fhir-generic")) {
        // Leave one disclosure open to check the detailed report as well as the label.
        if (name === "ips-full") {
          await click(".clinical-checks");
          await waitFor('document.querySelector("#profile-results li")');
          assert.equal(await ev('document.querySelector("#profile-results li a").hash'), "#ips-full");
        }
        const before = await headerSnapshot();
        assert.ok(before.markup.length >= 2, name + " identity and provenance");
        const clinical = await ev(
          'document.querySelector(".record-views [aria-pressed=true]").dataset.pluginTab'
        );
        await click('.record-views [data-plugin-tab="fhir-generic"]');
        await waitFor('document.querySelector(".fi-filter")');
        await fits(name + " FHIR");
        assert.deepEqual(await headerSnapshot(), before, name + " header in FHIR");
        assert.ok(await ev('!!document.querySelector("#wire-report")'));
        await click('.record-views [data-plugin-tab="' + clinical + '"]');
        await waitFor('!document.querySelector(".fi-filter")');
        assert.deepEqual(await headerSnapshot(), before, name + " header on return");
      }
      await click(".wire-toggle");
      console.log(width, name, total, "B");
    }
  }
  assert.equal(
    page.requests.some((url) => url.includes("/demo-shl/")),
    false
  );
} catch (error) {
  console.error(await ev("document.body.innerText.slice(0,450)"));
  throw error;
} finally {
  page.close();
  server.stop(true);
  rmSync(profile, { recursive: true, force: true });
}
