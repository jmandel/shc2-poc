/**
 * legacy-demo-shim.test.ts — Verifies exact legacy v0 demo-QR recognition, outer signature
 * preservation, Merkle v1 substitution via `shc2-merkle-decode.wasm`, and retired-codec errors.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { computeSaltedCardHash, HASH_BUCKET_JWS_TYP, signHashBucket } from "../../../src/auth.ts";
import {
  CHECK_BYTES,
  MERKLE_CODEC_ID,
  pack,
  parseEnvelope,
} from "../../../src/card.ts";
import { asBufferSource, b64uDecode, b64uEncode } from "../../../src/encoding.ts";
import { hex, hexToBytes } from "../../../src/host.ts";
import { getLocalMerkleRuntime } from "../../../src/merkle-local.ts";
import { sha256Sync } from "../../../src/sha256.ts";
import { bytesToDigits, SCHEME } from "../../../src/transport.ts";
import {
  CardError,
  DEMO_ISSUER_URL,
  DEMO_JWKS,
  LEGACY_DEMO_CARD_MAP,
  loadFromBytes,
  loadFromCard,
  loadFromText,
  loadRecord,
  RETIRED_LEGACY_CODECS,
  sourceFromLocation,
} from "./load.ts";
import {
  lookupLegacyDemoCard,
  lookupRetiredLegacyCodec,
  resolveEquivalentMerkleCard,
} from "./legacy-demo-shim.ts";

const MERKLE_RT = await getLocalMerkleRuntime();

/** Authentic published legacy v0 cards extracted verbatim from `main` (17d9bab). */
const LEGACY_CYCLE_LOG_MINIMAL_B64U =
  "AINPY9ejHW4taq7Ht7yxRvmEXzQr_EcjjP9BatbAtcDCAFCpsfvSaNHMF3hrWkxrEM0NiAmM8fF4xTUw0F_xchc5tg";

const LEGACY_PGX_ES384_B64U =
  "gAACBAAVbGFiLnNtYXJ0aGVhbHRoLmNhcmRzulmoUcODNTkAYFXJZR21wCihrZYh21vG9Mh8kwSWHumxJQc1lkbYYKJSKcvyNh3PM6gQorty_Dbc7IRIvKaL-_ZzEOX9pmgLkCbhisxBmGKnR4lGkVZDS4rZlwTyE2YdwZRK2UjgsfjpCADeVgISw2DKFsKs4hje5McLvXXut9ZnqGsLUdgh8LlGUAlvAACLsjqV1cYRyxfDD8tturigQMoZUPxgtTyk1UNKKYAO8e4TWlmn5dHVTArNTL7bppsNu-BnXl1TggGbMQZ9z21n8l2S03Y8f5vYmGsbfYArMg";

const LEGACY_FHIR_GENERIC_ES384_B64U =
  "gAACBAAVbGFiLnNtYXJ0aGVhbHRoLmNhcmRzulmoUcODNTkAYPG6aIQzq9vpK-bLbCwyyAU3FGWLoELAhA4F9dmvVKc6GRjSAU84Apj1goHWw4xCWvj5dbzWWx5aAUtU4kxK0prG_I2vkWvtYJHnH--O_tNXQIAFap4w8HDu6RGbETCgFwIJzAMAAI7iFsnD1xzEGk3KR1ZmZyE9P7TE0fgWmrJFvHWAsufNgX4RLb02nQFplpANLogznI3xdU6QWiLk4YB4NPerpKkEahUPgQaxEgLD1v1jPbytuyp051lbl8f6_wY-HWNbuNCxjS-qgEaVgECTlRwbOpJ8G8chVtZWed6UjvA44hcei0Dul5_CNXDbzUjhZQ8_ST77vP788_2zWmrRnIj6_uFigjwYWbgkcEkxIkFIKcdtCrCZ8UaakL2iT4TphfwOtnTl0zsO40FBadr7qt04uWu9dxeaMKkjkSPkZuFDLCzDBJJBOwCsTw";

const LEGACY_SHLINK_ONLY_HASH_LISTED_B64U =
  "gAABFWxhYi5zbWFydGhlYWx0aC5jYXJkc8sxhgAg7w8ySziHTAPaibwCgPxFsYWIuc21hcnRoZWFsdGguY2FyZHMvZGVtby1zaGwvaXBzLWVkLXRyYXVtYS5qd2UXFY8DI-7bZXZqVs5jFV0iwxmXnx4PiN9bnc48EBNZbvAevdKg-FV-Dozq2NhAiohAqOTC6trCQKjkwtzmzMrkQKbq2trC5PJAVkCYwsTmBmC";

/** Local offline fetchFn serving Merkle WASM, MKV1 objects, and DEMO_JWKS (plus optional extra routes). */
function makeLocalFetch(extra?: (url: string) => Response | Promise<Response> | null): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (extra) {
      const hit = await extra(url);
      if (hit) return hit;
    }
    if (url.endsWith("/.well-known/jwks.json")) {
      return new Response(JSON.stringify(DEMO_JWKS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("shc2-merkle-decode.wasm")) {
      return new Response(asBufferSource(MERKLE_RT.decodeWasmBytes), {
        status: 200,
        headers: { "content-type": "application/wasm" },
      });
    }
    const objMatch = /([0-9a-f]{64})\.bin(?:\?|$)/i.exec(url);
    if (objMatch) {
      const p = join(MERKLE_RT.objectsDir, `${objMatch[1]!.toLowerCase()}.bin`);
      if (existsSync(p)) {
        return new Response(asBufferSource(new Uint8Array(readFileSync(p))), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

const localFetch = makeLocalFetch();

describe("legacy-demo-shim tables", () => {
  test("every entry in LEGACY_DEMO_CARD_MAP resolves to a valid Merkle v1 card", () => {
    const entries = Object.entries(LEGACY_DEMO_CARD_MAP);
    expect(entries.length).toBe(93);
    for (const [digest, entry] of entries) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      const resolved = resolveEquivalentMerkleCard(entry);
      expect(resolved).not.toBeNull();
      expect(resolved!.card.codec).toEqual({ id: MERKLE_CODEC_ID });
      expect(resolved!.merkleBytes).toBeGreaterThan(5);
    }
  });

  test("resolveEquivalentMerkleCard also supports targetKind: demo", () => {
    const resolved = resolveEquivalentMerkleCard({
      legacyCodec: "ips-full",
      legacyBytes: 680,
      domain: "ips-full",
      sampleName: "us-polypharmacy-ips",
      targetKind: "demo",
      targetId: "ips-full/us-polypharmacy-ips",
    });
    expect(resolved).not.toBeNull();
    expect(resolved!.card.codec).toEqual({ id: MERKLE_CODEC_ID });
  });

  test("RETIRED_LEGACY_CODECS registers id 2 (fhir-generic) and all 15 retired v0 WASM SHA-256s", () => {
    expect(RETIRED_LEGACY_CODECS.byId[2]?.name).toBe("fhir-generic");
    expect(Object.keys(RETIRED_LEGACY_CODECS.bySha256).length).toBe(15);
    expect(lookupRetiredLegacyCodec({ id: 2 })?.name).toBe("fhir-generic");
    expect(lookupRetiredLegacyCodec({ id: 1 })).toBeNull();
    expect(lookupRetiredLegacyCodec({ id: MERKLE_CODEC_ID })).toBeNull();
  });
});

describe("legacy-demo-shim transport & envelope decoding", () => {
  test("matches unsigned legacy demo QR from decimal digits (shc2:/... and viewer URL #shc2:/...)", async () => {
    const legacyBytes = b64uDecode(LEGACY_CYCLE_LOG_MINIMAL_B64U);
    const digits = bytesToDigits(legacyBytes);
    const currentMerkle = await loadRecord(
      { kind: "sample", name: "minimal" },
      { fetchFn: localFetch, useWorker: false },
    );

    // 1. Bare shc2:/<digits>
    const fromCard = await loadFromCard(`${SCHEME}${digits}`, {
      fetchFn: localFetch,
      useWorker: false,
    });
    expect(fromCard.bundle).toEqual(currentMerkle.bundle);
    expect(fromCard.auth.kind).toBe("unsigned");
    expect(fromCard.card?.codecId).toBe(MERKLE_CODEC_ID);
    expect(fromCard.card?.merkle?.verified).toBe(true);
    expect(fromCard.legacyUpgrade).toEqual({
      legacyCodec: "cycle-log",
      legacyBytes: legacyBytes.length,
      merkleBytes: currentMerkle.innerRawBody!.length + CHECK_BYTES,
      domain: "cycle-log",
      sampleName: "minimal",
    });

    // 2. Full viewer URL https://.../view#shc2:/<digits> via loadFromText AND sourceFromLocation
    const viewerUrl = `https://lab.smarthealth.cards/view/#${SCHEME}${digits}`;
    const fromUrlText = await loadFromText(viewerUrl, {
      fetchFn: localFetch,
      useWorker: false,
    });
    expect(fromUrlText.bundle).toEqual(currentMerkle.bundle);
    expect(fromUrlText.legacyUpgrade).toEqual(fromCard.legacyUpgrade);

    const locSource = sourceFromLocation({ hash: `#${SCHEME}${digits}`, search: "" });
    expect(locSource).toEqual({ kind: "shc2", digits });
    const fromLoc = await loadRecord(locSource, { fetchFn: localFetch, useWorker: false });
    expect(fromLoc.bundle).toEqual(currentMerkle.bundle);
    expect(fromLoc.legacyUpgrade).toEqual(fromCard.legacyUpgrade);
  });

  test("matches legacy demo QR from base64url (shc2:/b/<b64u>, viewer URL, and raw bytes)", async () => {
    const legacyBytes = b64uDecode(LEGACY_CYCLE_LOG_MINIMAL_B64U);
    const b64u = b64uEncode(legacyBytes);
    const currentMerkle = await loadRecord(
      { kind: "sample", name: "minimal" },
      { fetchFn: localFetch, useWorker: false },
    );

    const fromB64Link = await loadFromCard(`${SCHEME}b/${b64u}`, {
      fetchFn: localFetch,
      useWorker: false,
    });
    expect(fromB64Link.bundle).toEqual(currentMerkle.bundle);
    expect(fromB64Link.legacyUpgrade?.sampleName).toBe("minimal");
    expect(fromB64Link.legacyUpgrade?.legacyCodec).toBe("cycle-log");

    const fromB64Url = await loadFromText(`https://lab.smarthealth.cards/view/#${SCHEME}b/${b64u}`, {
      fetchFn: localFetch,
      useWorker: false,
    });
    expect(fromB64Url.bundle).toEqual(currentMerkle.bundle);
    expect(fromB64Url.legacyUpgrade).toEqual(fromB64Link.legacyUpgrade);

    const fromBytes = await loadFromBytes(legacyBytes, {
      fetchFn: localFetch,
      useWorker: false,
    });
    expect(fromBytes.bundle).toEqual(currentMerkle.bundle);
    expect(fromBytes.legacyUpgrade).toEqual(fromB64Link.legacyUpgrade);
  });

  test("matches ES384-signed legacy extension card, verifies real outer ES384 signature, and preserves auth metadata", async () => {
    const legacyBytes = b64uDecode(LEGACY_PGX_ES384_B64U);
    const env = parseEnvelope(legacyBytes);
    expect(env.auth.kind).toBe("inline-sig");

    const currentMerkle = await loadRecord(
      { kind: "alias", name: "pgx-cpic/high-risk-multi" },
      { fetchFn: localFetch, useWorker: false },
    );

    const rec = await loadFromBytes(legacyBytes, {
      fetchFn: localFetch,
      jwks: DEMO_JWKS,
      useWorker: false,
    });

    // Real outer ES384 signature verification passed and is preserved!
    expect(rec.auth.kind).toBe("signed-ok");
    if (rec.auth.kind === "signed-ok") {
      expect(rec.auth.algName).toBe("ES384");
    }
    // Inner card decoded via shc2-merkle-decode.wasm to the exact equivalent bundle!
    expect(rec.bundle).toEqual(currentMerkle.bundle);
    expect(rec.card?.codecId).toBe(MERKLE_CODEC_ID);
    expect(rec.card?.merkle?.verified).toBe(true);
    expect(rec.legacyUpgrade).toEqual({
      legacyCodec: "pgx-cpic",
      legacyBytes: env.inner.rawBody.length + CHECK_BYTES,
      merkleBytes: currentMerkle.innerRawBody!.length + CHECK_BYTES,
      domain: "pgx-cpic",
      sampleName: "high-risk-multi",
    });
  });

  test("matches ES384-signed legacy fhir-generic (id: 2) card and preserves outer ES384 auth", async () => {
    const legacyBytes = b64uDecode(LEGACY_FHIR_GENERIC_ES384_B64U);
    const env = parseEnvelope(legacyBytes);
    expect(env.auth.kind).toBe("inline-sig");
    expect(env.inner.codec).toEqual({ id: 2 });

    const currentMerkle = await loadRecord(
      { kind: "alias", name: "fhir-generic/immunization-4doses" },
      { fetchFn: localFetch, useWorker: false },
    );

    const rec = await loadFromCard(`${SCHEME}${bytesToDigits(legacyBytes)}`, {
      fetchFn: localFetch,
      jwks: DEMO_JWKS,
      useWorker: false,
    });

    expect(rec.auth.kind).toBe("signed-ok");
    expect(rec.bundle).toEqual(currentMerkle.bundle);
    expect(rec.legacyUpgrade?.legacyCodec).toBe("fhir-generic");
    expect(rec.legacyUpgrade?.sampleName).toBe("immunization-4doses");
  });

  test("tampered ES384 signature on legacy demo card fails outer auth loudly (D1/D2) while still decoding inner card", async () => {
    const tampered = b64uDecode(LEGACY_PGX_ES384_B64U).slice();
    const env = parseEnvelope(tampered);
    // Flip 1 bit inside the outer signature region (before inner.rawBody) and recompute 2-byte check
    const sigPos = tampered.length - CHECK_BYTES - env.inner.rawBody.length - 10;
    tampered[sigPos]! ^= 0x01;
    const body = tampered.subarray(0, tampered.length - CHECK_BYTES);
    tampered.set(sha256Sync(body).subarray(0, CHECK_BYTES), body.length);

    const rec = await loadFromBytes(tampered, {
      fetchFn: localFetch,
      jwks: DEMO_JWKS,
      useWorker: false,
    });

    expect(rec.auth.kind).toBe("signed-invalid");
    expect(rec.auth.loud).toBe(true);
    expect(rec.bundle).not.toBeNull();
    expect(rec.legacyUpgrade?.legacyCodec).toBe("pgx-cpic");
  });

  test("matches hash-listed legacy link-only card (fhir-generic/shlink-only) and preserves real hash-bucket verification", async () => {
    const legacyBytes = b64uDecode(LEGACY_SHLINK_ONLY_HASH_LISTED_B64U);
    const env = parseEnvelope(legacyBytes);
    expect(env.auth.kind).toBe("hash-bucket");
    if (env.auth.kind !== "hash-bucket") throw new Error("expected hash-bucket");

    const digestHex = hex(await computeSaltedCardHash(env.auth.salt, env.inner.rawBody));
    const prefix = digestHex.slice(0, 4);

    // Sign a mock ML-DSA-65 hash bucket containing this exact legacy salted digest
    const keyFile = JSON.parse(readFileSync("web/site/demo-key.jwk.json", "utf8"));
    const mlDsaPriv = await crypto.subtle.importKey("jwk", keyFile.privateJwk, { name: "ML-DSA-65" }, true, ["sign"]);
    const mlDsaKid = DEMO_JWKS.keys.find((k) => k.kty === "AKP")!.kid!;
    const bucketJws = await signHashBucket(
      { prefix, iss: DEMO_ISSUER_URL, iat: Math.floor(Date.now() / 1000), hashes: [digestHex] },
      mlDsaPriv,
      mlDsaKid,
    );
    expect(HASH_BUCKET_JWS_TYP).toBe("shc2-hash-bucket+jwt");

    const bucketFetch = makeLocalFetch((url) => {
      if (url.endsWith(`/.well-known/shc2-hashes/${prefix}.json`)) {
        return new Response(JSON.stringify({ jws: bucketJws }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return null;
    });

    const rec = await loadFromBytes(legacyBytes, {
      fetchFn: bucketFetch,
      jwks: DEMO_JWKS,
      useWorker: false,
    });

    expect(rec.auth.kind).toBe("hash-listed-ok");
    expect(rec.bundle).toBeNull();
    expect(rec.shlink).toBeDefined();
    expect(rec.card?.shlinkOnly).toBe(true);
    expect(rec.legacyUpgrade?.legacyCodec).toBe("fhir-generic");
    expect(rec.legacyUpgrade?.sampleName).toBe("shlink-only");
  });
});

describe("retired legacy v0 codecs (custom non-demo cards) & zero false positives", () => {
  test("custom non-demo card using retired id: 2 (fhir-generic) throws friendly retired-codec CardError", async () => {
    const customFhirGeneric = pack({
      codec: { id: 2 },
      input: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03]),
    });
    expect(lookupLegacyDemoCard(parseEnvelope(customFhirGeneric).inner)).toBeNull();

    let caught: unknown;
    try {
      await loadFromBytes(customFhirGeneric, { fetchFn: localFetch, useWorker: false });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(CardError);
    const err = caught as CardError;
    expect(err.refusal).toBe(true);
    expect(err.message).toMatch(/Retired legacy v0 WASM codec/i);
    expect(err.message).toContain("fhir-generic");
    expect(err.message).toMatch(/id 2/);
    expect(err.message).toMatch(/Card Composer/i);
  });

  test("custom non-demo card using a retired v0 WASM SHA-256 hash throws friendly retired-codec CardError", async () => {
    const ipsRetiredSha = Object.entries(RETIRED_LEGACY_CODECS.bySha256).find(
      ([, info]) => info.name === "ips-full",
    )![0];
    const customIps = pack({
      codec: { sha256: hexToBytes(ipsRetiredSha) },
      input: new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50]),
    });

    let caught: unknown;
    try {
      await loadFromBytes(customIps, { fetchFn: localFetch, useWorker: false });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(CardError);
    const err = caught as CardError;
    expect(err.refusal).toBe(true);
    expect(err.message).toMatch(/Retired legacy v0 WASM codec/i);
    expect(err.message).toContain("ips-full");
    expect(err.message).toContain(ipsRetiredSha.slice(0, 12));
    expect(err.message).toMatch(/Card Composer/i);
  });

  test("zero false positives on valid Merkle v1 (id: 3) and raw (id: 1) cards", async () => {
    const merkleRec = await loadRecord(
      { kind: "sample", name: "copper-iud" },
      { fetchFn: localFetch, useWorker: false },
    );
    expect(merkleRec.card?.codecId).toBe(MERKLE_CODEC_ID);
    expect(merkleRec.legacyUpgrade).toBeUndefined();

    const miniBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }],
    };
    const rawCard = pack({
      codec: { id: 1 },
      input: new TextEncoder().encode(JSON.stringify({ bundle: miniBundle })),
    });
    const rawRec = await loadFromBytes(rawCard, { fetchFn: localFetch, useWorker: false });
    expect(rawRec.card?.codecId).toBe(1);
    expect(rawRec.bundle).toEqual(miniBundle);
    expect(rawRec.legacyUpgrade).toBeUndefined();
  });

  test("unknown non-retired codec id and unknown hash keep standard unregistered-codec errors", async () => {
    const unknownIdCard = pack({ codec: { id: 99 }, input: new Uint8Array([1, 2, 3, 4]) });
    await expect(
      loadFromBytes(unknownIdCard, { fetchFn: localFetch, useWorker: false }),
    ).rejects.toThrow(/needs codec number 99, which is not registered/);

    const unknownHashCard = pack({
      codec: { sha256: new Uint8Array(32).fill(7) },
      input: new Uint8Array([1, 2, 3, 4]),
    });
    await expect(
      loadFromBytes(unknownHashCard, { fetchFn: localFetch, useWorker: false }),
    ).rejects.toThrow(/names its codec by a SHA-256 hash/);
  });
});
