import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installEvidence, signSnapshot, snapshotDelta } from "./evidence.ts";
import { akpPubKeyFromJwk, computeSaltedCardHash, exportAkpJwk } from "./auth.ts";
import { packAuthHashCheck, packInnerBody } from "./card.ts";
import { hex } from "./encoding.ts";

const iss = "issuer.example.org/x";
const keys = (await crypto.subtle.generateKey("ML-DSA-65", true, ["sign", "verify"])) as CryptoKeyPair;
const policy = { iss, maxAgeSeconds: 80, publicKey: akpPubKeyFromJwk(await exportAkpJwk(keys.publicKey)) };
const inner = { codec: { id: 1 }, input: new TextEncoder().encode("shlink:/test") };
const salt = crypto.getRandomValues(new Uint8Array(16));
const card = packAuthHashCheck({ inner, iss, salt });
const hash = hex(await computeSaltedCardHash(salt, packInnerBody(inner)));
const low = "00".repeat(32),
  high = "ff".repeat(32);
const sign = (iat: number, hashes: string[], revoked: string[] = []) =>
  signSnapshot({ iss, prefix: "", iat, exp: iat + 100, hashes, revoked }, keys.privateKey);
const first = await sign(10, [high, hash, low]);
const second = await sign(100, [low], [hash]);
const installed = await installEvidence(first, policy, 10);
const next = { ...policy, checkpoint: installed.checkpoint };
const delta = await snapshotDelta(first, second);

test("preload, restart and verify locally with native and pinned WASM", async () => {
  expect(first.length).toBe(33 + 20 + 3309 + 3 * 32);
  expect((await installed.check(card, 90)).status).toBe("ok");
  expect((await installed.check(card, 91)).status).toBe("stale");
  const stored = installed.exportSnapshot();
  const reload = await installEvidence(
    stored,
    {
      ...next,
      forceWasm: true,
      wasmBytes: readFileSync(new URL("../verify/ml-dsa-65.wasm", import.meta.url)),
    },
    50
  );
  stored.fill(0);
  expect((await reload.check(card, 50)).valid).toBe(true);
  await expect(reload.check(packAuthHashCheck({ inner, salt, iss: "other.org" }), 50)).rejects.toThrow();
  expect((await reload.check(packAuthHashCheck({ inner, iss, salt: new Uint8Array(16) }), 50)).status).toBe(
    "not-listed"
  );
});

test("mirror delta reconstructs signed bytes exactly, even after base expiry", async () => {
  expect(delta.length).toBe(33 + 20 + 3309 + 32 + 3 * 32);
  const current = await installEvidence(delta, next, 115, first);
  expect(current.exportSnapshot()).toEqual(new Uint8Array(second));
  expect((await current.check(card, 115)).status).toBe("revoked");
  const third = await sign(120, [hash], [hash]);
  const overlap = await installEvidence(third, policy, 120);
  expect((await overlap.check(card, 120)).status).toBe("revoked");
  const empty = await sign(130, []);
  const cleared = await installEvidence(
    await snapshotDelta(third, empty),
    { ...policy, checkpoint: overlap.checkpoint },
    130,
    third
  );
  expect((await cleared.check(card, 130)).status).toBe("not-listed");
});

test("reject malformed, forged or stale snapshots and updates without replacing evidence", async () => {
  await expect(sign(1, [hash, hash])).rejects.toThrow();
  await expect(sign(1, ["bad"])).rejects.toThrow();
  for (const t of [9, 91, 110]) await expect(installEvidence(first, policy, t)).rejects.toThrow();
  await expect(installEvidence(first, { ...policy, iss: "other.org" }, 10)).rejects.toThrow();
  await expect(installEvidence(first, { ...policy, publicKey: new Uint8Array(1952) }, 10)).rejects.toThrow();
  await expect(installEvidence(await sign(9, []), next, 10)).rejects.toThrow(/rollback/);
  await expect(installEvidence(await sign(10, []), next, 10)).rejects.toThrow(/conflicting/);
  await expect(installEvidence(delta, next, 115)).rejects.toThrow();
  await expect(installEvidence(delta, next, 115, second)).rejects.toThrow();
  for (const bytes of [delta, second]) {
    for (const i of [0, 8, 28, 52, 55, 90, bytes.length - 1]) {
      const altered = bytes.slice();
      altered[i] ^= 1;
      await expect(installEvidence(altered, next, 115, first)).rejects.toThrow();
    }
    await expect(installEvidence(bytes.slice(1), next, 115, first)).rejects.toThrow();
  }
  expect((await installed.check(card, 50)).valid).toBe(true);
});

test("10,000 entries and 1,000 new cards match transfer budgets", async () => {
  const hashes = Array.from({ length: 11000 }, (_, i) => i.toString(16).padStart(64, "0"));
  const before = await sign(1, hashes.slice(0, 10000));
  const after = await sign(2, hashes);
  const update = await snapshotDelta(before, after);
  expect(before.length).toBe(323362);
  expect(update.length).toBe(35394);
  const { checkpoint } = await installEvidence(before, policy, 1);
  const result = await installEvidence(update, { ...policy, checkpoint }, 2, before);
  expect(result.exportSnapshot()).toEqual(new Uint8Array(after));
});
