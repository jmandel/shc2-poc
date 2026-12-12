// Raster the actual Compose matrix with a four-module quiet zone. Decode
// the resulting pixels using ZBar, independently of the lab encoder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cardBytesFromText,
  qrVersionForBytes,
  toViewerQr,
  toLinkText,
  toQrText,
  VIEWER,
} from "../../src/transport.ts";
import { type QrCode } from "../../src/qr.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import { DOMAIN_PRESETS, GENERIC_PRESETS } from "../../web/core/compose/presets.ts";
import { composeCard, loadEs384Signer } from "../../web/core/compose/pipeline.ts";
import { createComposeStore } from "../../web/stores/compose-store.ts";
import { DEMO_ISSUER, DEMO_ISSUER_URL, loadFromBytes, loadVerifierWasm } from "../../web/core/viewer/load.ts";

import { resetMerkleWorkerClient } from "../../src/merkle-worker.ts";
import { TARGETS } from "../rigidity/samples.ts";
import { signCardInline } from "../../src/auth.ts";
import { AUTH_ALG, parseEnvelope } from "../../src/card.ts";
import { encodeLocalMerkle } from "../../src/merkle-local.ts";

function scan(qr: QrCode) {
  const scale = 6;
  const width = (qr.size + 8) * scale;
  const pixels = Buffer.alloc(width * width, 255);
  qr.modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let n = 0; n < scale; n++) {
        const offset = ((y + 4) * scale + n) * width + (x + 4) * scale;
        pixels.fill(0, offset, offset + scale);
      }
    }),
  );
  const input = Buffer.concat([Buffer.from(`P5\n${width} ${width}\n255\n`), pixels]);
  return execFileSync(
    "zbarimg",
    ["--nodbus", "-q", "--raw", "--set", "*.disable", "--set", "qrcode.enable", "-"],
    { input, encoding: "utf8" },
  ).trim();
}
const jwks = readFileSync(join(import.meta.dir, "../../web/dist/.well-known/jwks.json"), "utf8");
const fetchFn = Object.assign(
  async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input);
    assert.equal(raw.split("?")[0], DEMO_ISSUER_URL + "/.well-known/jwks.json");
    return new Response(jwks, { headers: { "content-type": "application/json" } });
  },
  { preconnect: fetch.preconnect },
);
const wasmBytes = await loadVerifierWasm();
const state = createComposeStore({ autoRecompute: false }).getState;
let scanned = 0,
  oversize = 0;
async function verify(name: string, card: Uint8Array, qr: QrCode | null, text: string) {
  const read = qr ? scan(qr) : toLinkText(card, VIEWER);
  if (qr) assert.equal(read, VIEWER + toQrText(card));
  const bytes = cardBytesFromText(read);
  assert.deepEqual(bytes, card);
  const record = await loadFromBytes(bytes, { fetchFn, wasmBytes, useWorker: false });
  assert.equal(record.auth.kind, "signed-ok");
  assert.equal(record.auth.algName, "ES384");
  assert.deepEqual(diffLex(parseLex(text), parseLex(record.text)), []);
  if (qr) scanned++;
  else oversize++;
  console.log(name, bytes.length, qr ? "V" + qr.version + "-L scanned" : "link only");
}

try {
  for (const preset of [...DOMAIN_PRESETS, ...GENERIC_PRESETS]) {
    state().selectPreset(preset.id);
    state().setBindLocalShl(false); // use the published link, without a second local signer
    state().setAuthType("signed-es384");
    const result = await composeCard({ state: state(), siteRootUrl: VIEWER.slice(0, -1) });
    assert(result?.merkle);
    await verify(preset.id, result.cardBytes, result.qr, result.merkle.inputJson);
  }
} finally {
  resetMerkleWorkerClient();
}
console.log("ES384 Compose presets verified", scanned, "scans and", oversize, "oversize links");
scanned = oversize = 0;
const { privateKey, kidPrefix } = await loadEs384Signer();
for (const target of TARGETS) {
  for (const { name, bundle, shlink } of await target.samples()) {
    const text = JSON.stringify({ bundle, shlink });
    const { cardRaw } = await encodeLocalMerkle(text, target.pack);
    const card = await signCardInline({
      card: parseEnvelope(cardRaw).inner.rawBody,
      privateKey,
      algId: AUTH_ALG.ES384,
      keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix },
    });
    const qr = qrVersionForBytes(card.length) === null ? null : toViewerQr(card);
    await verify(target.pack + "/" + name, card, qr, text);
  }
}
assert.equal(scanned + oversize, 69);
console.log("ES384 original suite verified", scanned, "scans and", oversize, "oversize links");
