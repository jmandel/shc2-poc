import { DOMAIN_CODECS_ORDERED } from "../../web/site/shared/codec-groups.ts";
import { AUTH_ALG } from "../../src/card.ts";
import registry from "../../registry.json";
import { versionFor } from "../../web/site/shared/qrfit.ts";
import { vectors } from "../../spec/vectors/auth.json";
import { mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { launch } from "./cdp.ts";
import { serveSite } from "./serve.ts";
import { DEMO_CARDS } from "../../web/core/viewer/data.ts";
import { packAuthHashCheck, parseEnvelope } from "../../src/card.ts";
import { cardBytesFromText, toLinkText } from "../../src/transport.ts";
import { computeSaltedCardHash, exportAkpJwk, signHashBucket } from "../../src/auth.ts";
import { hex } from "../../src/host.ts";

const vector = vectors.find((v) => v.name === "signed-es384-inline-qr")!;
const link = DEMO_CARDS.find((c) => c.kind === "hash-listed-link")!.viewerHash;
const inner = parseEnvelope(cardBytesFromText(link.slice(1))).inner;
const iss = "issuer.example.org";
const salt = crypto.getRandomValues(new Uint8Array(16));
const hash = hex(await computeSaltedCardHash(salt, inner.rawBody));
const prefix = hash.slice(0, 4);
const kp = (await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const key = await exportAkpJwk(kp.publicKey);
const jws = await signHashBucket(
  { iss, prefix, iat: Math.floor(Date.now() / 1000), hashes: [hash] },
  kp.privateKey,
  key.kid!,
);
const foreign = toLinkText(packAuthHashCheck({ iss, salt, inner }), "#");
const server = serveSite();
const profile = mkdtempSync(".scratch/tmp/evidence-");
const page = await launch(profile);
const origin = "http://localhost:" + server.port;
try {
  await page.goto(origin + "/evidence/", 'document.querySelector("#all-samples")');
  const evidence = await page.ev(`(() => {
    const groups = [...document.querySelectorAll("details[data-sample-group]")];
    for (const group of groups) group.querySelector("summary").click();
    const rows = [...document.querySelectorAll("tr[data-card-bytes]")];
    return {
      samples: rows.map(r => [r.querySelector("a").hash, Number(r.dataset.cardBytes), r.cells[5].textContent]),
      counts: [...document.querySelectorAll("[data-qr-version]")].map(k =>
        [Number(k.dataset.qrVersion), k.querySelector(".ev-kpi-value").textContent]),
      description: document.querySelector("#compression").innerText,
      modules: [...document.querySelectorAll("#sandbox tbody tr")].map(r => r.innerText),
      dots: document.querySelectorAll("#samples circle").length,
      methods: [...document.querySelectorAll("#auth-budget tbody th")].map(h => h.textContent),
    };
  })()`);
  assert.ok(
    evidence.description.includes("registry ID " + registry.codecs.find((c) => c.name === "fhir")!.id),
  );
  assert.ok(evidence.samples.length > 0);
  assert.equal(evidence.dots, evidence.samples.length);
  const versions = evidence.samples.map(([hash, size, shown]: [string, number, string]) => {
    const raw = cardBytesFromText(hash);
    assert.equal(raw.length, size);
    const version = versionFor(size, "viewer");
    assert.equal(shown, String(version ?? "Too large"));
    return version ?? Infinity;
  });
  for (const [v, shown] of evidence.counts) {
    assert.equal(shown, versions.filter((version: number) => version <= v).length + " / " + versions.length);
  }
  assert.deepEqual(evidence.methods.sort(), ["ES384 inline", "Hash list", "ML-DSA-65 inline"]);
  assert.equal(evidence.modules.length, 2);
  for (const row of evidence.modules) {
    assert.match(row, /Passed/);
    assert.doesNotMatch(row, /\b0 (pages|MiB)\b|raw\.wasm/);
  }
  console.log(versions.length, "unsigned examples matched the linked cards and QR totals");

  // Compare a card with its QR and a prepared record with its source without panning.
  for (const path of ["/evidence/", "/learn/capacity/"]) {
    if (path !== "/evidence/") await page.goto(origin + path, 'document.querySelector("#what-changed")');
    for (const width of [320, 375, 1280]) {
      await page.viewport(width, 16);
      await page.ev("document.fonts.ready.then(()=>true)");
      const layout = await page.ev(`(() => {
        const tables = [...document.querySelectorAll("main .tablewrap")];
        const samples = [...document.querySelectorAll("tr[data-card-bytes]")];
        return {
          fits: tables.length > 0 && tables.every(t => t.scrollWidth <= t.clientWidth + 1),
          aligned: samples.every(r => r.cells[3].offsetTop === r.cells[5].offsetTop),
        };
      })()`);
      assert.deepEqual(layout, { fits: true, aligned: true }, path + " at " + width);
    }
  }

  // Check the actual card delivered by each example, including its optional authentication.
  let checked = 0;
  for (const name of DOMAIN_CODECS_ORDERED) {
    await page.goto(origin + "/codecs/" + name + "/", 'document.querySelector("#about")');
    const rows = await page.ev(`Array.from(document.querySelectorAll("#samples tbody tr, #sample-files tbody tr"), r => ({
      hash: r.querySelector("th a").hash,
      text: r.querySelector("a[href$='.card.txt']").href,
      cells: [...r.cells].slice(1,4).map(c => c.textContent.trim())
    }))`);
    assert.ok(rows.length > 0, name);
    for (const width of [320, 375, 1280]) {
      await page.viewport(width, 16);
      await page.ev("document.fonts.ready.then(()=>true)");
      const layout = await page.ev(`(() => {
        const files = document.querySelector(".example-list summary");
        const x = files.getBoundingClientRect().right;
        files.click();
        const links = [...files.parentElement.querySelectorAll("a")];
        const result = {
          fits: document.documentElement.scrollWidth <= innerWidth,
          reachable: links.length === 2 && links.every(a => {
            const r = a.getBoundingClientRect();
            return a.hasAttribute("download") && r.height >= 44 && r.left >= 0 && r.right <= innerWidth;
          }),
          stable: Math.abs(files.getBoundingClientRect().right - x) < 1,
        };
        files.click();
        return result;
      })()`);
      assert.deepEqual(layout, { fits: true, reachable: true, stable: true }, name + " at " + width);
    }
    for (const row of rows) {
      const card = cardBytesFromText(row.hash);
      const download = await fetch(row.text);
      assert.ok(download.ok, row.text);
      assert.deepEqual(cardBytesFromText((await download.text()).trim()), card, row.text);
      const { auth } = parseEnvelope(card);
      const version = versionFor(card.length, "viewer");
      const method = auth.kind === "none" ? "Unsigned" : auth.kind === "hash-bucket" ? "Signed list"
        : auth.algId === AUTH_ALG.ES384 ? "ES384" : "ML-DSA-65";
      assert.deepEqual(row.cells, [
        method, card.length.toLocaleString("en-US") + " B", version ? "QR V" + version + "-L" : "Too large",
      ], row.text);
      checked++;
    }
  }
  console.log(checked, "card examples matched downloads, authentication, byte counts and QR versions");

  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
    window.questions = []; window.lookups = [];
    window.confirm = message => { questions.push(message); return location.search !== "?no" };
    const network = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).startsWith("https://issuer.example.org/")) return network(url, init);
      lookups.push([url,init]);
      return Response.json(String(url).endsWith("jwks.json") ? (location.search === "?independent" ? ${JSON.stringify(
        vector.jwks,
      )} : ${JSON.stringify({ keys: [key] })}) : ${JSON.stringify({ jws })});
    };`,
  });
  for (const [query, card, expect] of [
    ["demo", link, "Snapshot"],
    ["no", foreign, "declined"],
    ["yes", foreign, "Snapshot"],
  ] as const) {
    const start = page.requests.length;
    await page.goto(
      origin + "/view/?" + query + card,
      "document.body.innerText.includes(" + JSON.stringify(expect) + ")",
      15000,
    );
    const { questions, lookups } = await page.ev("({questions,lookups})");
    assert.equal(questions.length, query === "demo" ? 0 : 1);
    if (query !== "demo") assert.ok(questions[0].includes(prefix) && questions[0].includes(iss));
    assert.deepEqual(
      lookups.map(([url]: string[]) => url).sort(),
      query === "yes"
        ? [
            "https://" + iss + "/.well-known/jwks.json",
            "https://" + iss + "/.well-known/shc2-hashes/" + prefix + ".json",
          ]
        : [],
    );
    for (const [, options] of lookups)
      assert.deepEqual(options, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    assert.deepEqual(
      page.requests
        .slice(start)
        .filter((url) => /\.well-known\/(jwks|shc2-hashes)|demo-shl\/|issuer\.example\.org/.test(url)),
      [],
    );
    console.log(
      query,
      questions.length,
      "prompts",
      lookups.length,
      "simulated issuer requests, no linked record requests",
    );
  }
  await page.goto(
    origin + "/view/?independent#" + vector.qrText,
    'document.body.innerText.includes("Signed inline")',
  );
  assert.equal(await page.ev("questions.length"), 1);
  assert.deepEqual(await page.ev("lookups.map(([url])=>url)"), [
    "https://issuer.example.org/.well-known/jwks.json",
  ]);
  await page.waitFor('document.querySelector(".clinical-checks")');
  console.log("Python-issued ES384 card verified and decoded");
} catch (error) {
  console.error(await page.ev("document.body.innerText.slice(0,850)"), page.logs.slice(-3));
  throw error;
} finally {
  page.close();
  server.stop(true);
  rmSync(profile, { recursive: true, maxRetries: 3 });
}
