// After the site build. This tests the Chromium accessibility tree and keyboard
// behavior. A human screen-reader session and physical phone tests remain useful.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack } from "../../src/card.ts";
import { toLinkText } from "../../src/transport.ts";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";

const server = serveSite();
const base = "http://localhost:" + server.port + "/";
const profile = mkdtempSync(join(tmpdir(), "access-"));
const page = await launch(profile);
const { ev, send } = page;
const roles = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "combobox",
  "textbox",
  "slider",
  "image",
  "DisclosureTriangle",
]);

async function press(key: "Tab" | "Enter" | "ArrowRight") {
  for (const type of ["keyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", {
      type,
      key,
      code: key,
      windowsVirtualKeyCode: { Tab: 9, Enter: 13, ArrowRight: 39 }[key],
    });
  }
}

async function check(route: string, selector: string) {
  await page.waitFor("document.querySelector(" + JSON.stringify(selector) + ")", 60000);
  for (const [width, font] of [
    [320, 20],
    [375, 16],
    [1089, 16],
    [1280, 16],
  ] as const) {
    await page.viewport(width, font, 800);
    await ev("document.fonts.ready.then(()=>true)");
    await Bun.sleep(80);
    const label = route + " at " + width;
    assert.ok(await ev("document.documentElement.scrollWidth <= innerWidth"), label + " overflow");
    assert.ok(await ev(`(() => {
      const nav = document.querySelector("header.site .sections").getBoundingClientRect();
      return !nav.width || [...document.querySelectorAll(".mark-title > *")]
        .every(item => item.getBoundingClientRect().right <= nav.left);
    })()`), label + " title overlaps navigation");
    const { nodes } = await send("Accessibility.getFullAXTree");
    const visible = nodes.filter((n: any) => !n.ignored);
    const controls = visible.filter((n: any) => roles.has(n.role.value));
    assert.ok(controls.length > 0, label);
    assert.deepEqual(
      controls.filter((n: any) => !n.name?.value).map((n: any) => n.role.value),
      [],
      label,
    );
    assert.equal(visible.filter((n: any) => n.role.value === "main").length, 1, label);
  }
}

try {
  await send("Accessibility.enable");
  let card = "";
  for (const [route, ready] of [
    ["", ".gallery img"],
    ["explore/", ".record-output .size-readout"],
    ["compose/?codec=bp-smbp&sample=minimal-7d", "#open-viewer-btn"],
    ["learn/anatomy/", "h1"],
    ["cards/", ".card-guide"],
    ["build/", "#roles"],
    ["evidence/", "#samples"],
    ["view/", "#install-reader"],
    ["view/#", "#pivot-compose"],
    ["author/", "textarea"],
  ] as const) {
    await page.viewport(320, 20, 740);
    await send("Network.clearBrowserCache");
    const start = performance.now();
    await page.goto(
      route === "view/#" ? card : base + route,
      "document.querySelector(" + JSON.stringify(ready) + ")",
      60000,
    );
    if (!route) card = await ev('document.querySelector(".scan-example").href');
    const ms = Math.round(performance.now() - start);
    await check(route, ready);
    const hash = await ev("location.hash");
    // The reader intentionally focuses a new card heading on same-tab loads.
    if (route === "view/#") await ev('document.querySelector(".skip").focus()');
    else await press("Tab");
    assert.ok(await ev('document.activeElement.matches(".skip")'), route);
    await press("Enter");
    await Bun.sleep(100);
    assert.equal(await ev("document.activeElement.id"), "main", route);
    if (route.startsWith("view/")) assert.equal(await ev("location.hash"), hash, route);
    await press("Tab");
    assert.ok(await ev('!!document.activeElement.closest("main")'), route);
    console.log(route || "home", ms + "ms", await ev("document.querySelector('h1')?.innerText"));
    if (route.startsWith("compose/")) {
      assert.match(
        await ev('document.querySelector("#preset-select").selectedOptions[0].textContent'),
        /minimal-7d/,
      );
      await page.viewport(375, 16, 800);
      await ev('document.querySelector(".compose-mobile-jump").click()');
      assert.equal(await ev("document.activeElement.id"), "preview-panel");
      await ev('document.querySelector("input[name=link-mode]:checked").focus()');
      await press("ArrowRight");
      await check("hybrid", "#shl-compare");
      await press("ArrowRight");
      await page.waitFor('document.querySelector("input[name=link-mode]:checked").value==="link-only"');
      await check("Health Link", "#shl-compare");
      assert.ok(await ev('!document.querySelector("#shape-result")'));
      await ev(`(()=>{
        const el=document.getElementById("shl-label-input");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"é".repeat(65));
        el.dispatchEvent(new Event("input",{bubbles:true}));
      })()`);
      await check("oversize Health Link label", "#json-error");
      assert.match(await ev('document.querySelector("#json-error").innerText'), /128 UTF-8 bytes/);
      assert.ok(await ev('!document.querySelector("#open-viewer-btn")'));
    }
    if (route === "explore/") {
      await ev(
        '(()=>{const el=document.querySelector(".record-input select");el.value="series";el.dispatchEvent(new Event("change",{bubbles:true}))})()',
      );
      await check("capacity", ".record-output .size-readout");
    }
  }
  // Force recoverable errors, then use the public recovery controls.
  await ev(`(()=>{
    const el=document.querySelector("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"{");
    el.dispatchEvent(new Event("input",{bubbles:true}));
    document.querySelector(".tools button.primary").click();
  })()`);
  await check("author parse error", "[role=alert]");
  await ev(
    `Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="Reset workshop").click()`,
  );
  await ev('document.querySelector(".tools button.primary").click()');
  await check("author recovery", ".verdict");

  const unknown = pack({ codec: { id: 88 }, input: new Uint8Array([1, 2]) });
  await page.goto(toLinkText(unknown, base + "view/#"));
  await check("unknown codec", "#error");
  assert.equal(await ev("document.activeElement.id"), "error");
  assert.ok(await ev('!document.querySelector("#pivot-compose")'));
  assert.match(await ev('document.querySelector("#error").innerText'), /codec number 88/);

  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `const original=window.fetch;
      window.fetch=(...args)=>{
        if (String(args[0]).endsWith(".card.json")) {
          window.fetch=original;
          return Promise.resolve(new Response("",{status:503}));
        }
        return original(...args);
      }`,
  });
  await page.goto(base + "explore/");
  await check("missing example", ".record-output [role=alert]");
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await ev('document.querySelector(".record-output button").click()');
  await check("example retry", ".size-readout");
  console.log("Author and capacity errors recovered");
  assert.deepEqual(page.logs, []);
  assert.deepEqual(page.failures, []);
} finally {
  page.close();
  server.stop(true);
  rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
}
