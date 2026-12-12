import { vectors } from "../../spec/vectors/auth.json";
import { mkdtempSync } from "node:fs";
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
const page = await launch(mkdtempSync(".scratch/tmp/evidence-"));
const origin = "http://localhost:" + server.port;
try {
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
    window.questions = []; window.lookups = [];
    window.confirm = message => { questions.push(message); return location.search !== "?no" };
    const network = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).startsWith("https://issuer.example.org/")) return network(url, init);
      lookups.push([url,init]);
      return Response.json(String(url).endsWith("jwks.json") ? (location.search === "?independent" ? ${JSON.stringify(vector.jwks)} : ${JSON.stringify({ keys: [key] })}) : ${JSON.stringify({ jws })});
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
}
