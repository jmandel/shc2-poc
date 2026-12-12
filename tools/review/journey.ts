// Reproduce the public walkthrough with synthetic data. No private key is saved.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportEcJwk, kidPrefix8, signCardInline, verifyCardInline } from "../../src/auth.ts";
import { AUTH_ALG, MERKLE_CODEC_ID, parse, parseEnvelope } from "../../src/card.ts";
import { compileShape } from "../../src/card-shape.ts";
import { encodeLocalMerkle, getLocalMerkleRuntime } from "../../src/merkle-local.ts";
import { catalog, release } from "../../src/pack-catalog.ts";
import { qrToSvg } from "../../src/qr.ts";
import { cardBytesFromText, toViewerQr, toQrText, VIEWER } from "../../src/transport.ts";
import { install, openInstallation } from "../cards/publication.ts";
import { issuerPack, packFor } from "../cards/release.ts";
import { reviewSelection } from "../cards/selection.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import { scan } from "../site-qa/scan.ts";

const [dir, action] = process.argv.slice(2);
if (!dir) throw Error("Usage: bun tools/review/journey.ts NEW_DIRECTORY [read]");
const iss = "issuer.example.org";
const cases = [
  ["bp-smbp", "minimal-7d", "strict"],
  ["ips-full", "ed-trauma-transfer", "open"],
] as const;
const read = (path: string) => readFileSync(path, "utf8");
const save = (name: string, value: string | Uint8Array) =>
  writeFileSync(join(dir, name), value, { flag: "wx" });
const shape = (id: string) => compileShape(JSON.parse(read("cards/" + id + ".json")));

async function issue() {
  mkdirSync(dir);
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = await exportEcJwk(kp.publicKey);
  save("issuer.json", JSON.stringify({ keys: [jwk] }));
  const runtime = await getLocalMerkleRuntime();
  for (const [id, example, mode] of cases) {
    const receipt = await install(join(dir, id), [id], catalog, "web/generated/packs/objects");
    let text = read("codecs/" + id + "/examples/" + example + ".json");
    if (mode === "open") {
      // Insert one synthetic local extension without reserializing other numbers.
      text = text.replace(
        '"resourceType": "Patient",',
        '$& "extension":[{"url":"https://example.org/local","valueDecimal":1.2500}],'
      );
    }
    const selected = reviewSelection(text, { cardUse: id, mode, assess: shape(id) });
    assert.equal(selected.assessment?.match, mode);
    const pack = packFor(id);
    issuerPack(id, pack, {
      base: runtime.a0BaselineHash,
      decoder: runtime.decodeWasmSha256,
      hash: runtime.manifestHashForDomain(pack),
    });
    const encoded = await encodeLocalMerkle(text, pack);
    const signed = await signCardInline({
      card: parse(encoded.cardRaw),
      algId: AUTH_ALG.ES384,
      privateKey: kp.privateKey,
      keyRef: { kind: "iss-kid", iss, kidPrefix: await kidPrefix8(jwk.kid!) },
    });
    const qr = toViewerQr(signed);
    const scanned = scan(qr);
    assert.equal(scanned, VIEWER + toQrText(signed));
    save(id + ".json", text);
    save(id + ".bin", encoded.cardRaw);
    save(id + ".signed", signed);
    save(id + ".svg", qrToSvg(qr));
    save(id + ".txt", scanned);
    const { costs, ...sections } = encoded.breakdown!;
    const report = {
      id,
      mode,
      entries: selected.entries,
      receipt,
      pack: encoded.manifestHash,
      sections,
      unsigned: encoded.cardRaw.length,
      signed: signed.length,
      version: qr.version,
    };
    save(id + ".report.json", JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

async function replay() {
  const keys = JSON.parse(read(join(dir, "issuer.json")));
  const policy = { jwks: keys, jwksIssuer: iss, allowedAlgs: [AUTH_ALG.ES384] };
  for (const [id, , mode] of cases) {
    const reader = await openInstallation(join(dir, id), release);
    const bytes = cardBytesFromText(read(join(dir, id + ".txt")));
    const parsed = parseEnvelope(bytes);
    assert.equal((await verifyCardInline(parsed, policy)).valid, true);
    const { codec, input } = parsed.inner;
    assert.ok("id" in codec && codec.id === MERKLE_CODEC_ID);
    const decoded = await reader.decode(input);
    assert.equal(shape(id)(JSON.parse(decoded.text).bundle).match, mode);
    save(id + ".decoded.json", decoded.text);
    const changed = bytes.slice();
    changed[changed.length - 1] ^= 1;
    assert.throws(() => parseEnvelope(changed), /card check failed/);
    assert.equal(
      (await verifyCardInline(parsed, { ...policy, jwksIssuer: "other.example.org" })).valid,
      false
    );
    if (id === "ips-full") {
      const bp = await openInstallation(join(dir, "bp-smbp"), release);
      await assert.rejects(bp.decode(input), /Pack unavailable offline/);
    }
  }
}
if (action === "read") {
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (url: unknown): Promise<never> => {
      requests.push(String(url));
      throw Error("Network disabled");
    },
    { preconnect: () => {} }
  );
  await replay();
  assert.deepEqual(requests, []);
} else {
  await issue();
  execFileSync(process.execPath, [import.meta.path, dir, "read"], { stdio: "inherit" });
  for (const [id] of cases) {
    const load = (suffix: string) => parseLex(read(join(dir, id + suffix)));
    assert.deepEqual(diffLex(load(".json"), load(".decoded.json")), []);
  }
  console.log("Both scans verified offline and matched exactly. Tampering and missing support rejected.");
}
