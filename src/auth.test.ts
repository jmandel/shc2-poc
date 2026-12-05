import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  akpPubKeyFromJwk,
  computeSaltedCardHash,
  computeShc2Binding,
  exportAkpJwk,
  jwkThumbprint,
  keyHint8,
  kidPrefix8,
  signCardInline,
  signHashBucket,
  signShcMlDsa65,
  verifyCardInline,
  verifyCardOnlineHashBucket,
  verifyHashBucket,
  verifyShcMlDsa65,
  type HashBucketPayload,
  type Jwks,
} from "./auth.ts";
import { pack, packAuthHashCheck, packInnerBody, parseEnvelope } from "./card.ts";
import { hex } from "./host.ts";
import { b64uEncode, encryptShlJwe, resolveShl, type ShlPayload } from "./shl.ts";
import { ML_DSA_65_PK_BYTES } from "../verify/verifier.ts";

const wasmBytes = new Uint8Array(readFileSync(new URL("../verify/ml-dsa-65.wasm", import.meta.url)));

async function generateIssuer(iss = "issuer.example.org") {
  const kp = await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, ["sign", "verify"]);
  const jwk = await exportAkpJwk(kp.publicKey);
  const jwks: Jwks = { keys: [jwk] };
  const pubBytes = akpPubKeyFromJwk(jwk);
  return { iss, kp, jwk, jwks, pubBytes, kid: jwk.kid! };
}

describe("AKP JWK & RFC 9964 thumbprint helpers", () => {
  test("exports AKP JWK with RFC 9964 thumbprint kid and extracts 1952-byte ML-DSA-65 pubkey", async () => {
    const { jwk, pubBytes } = await generateIssuer();
    expect(jwk.kty).toBe("AKP");
    expect(jwk.alg).toBe("ML-DSA-65");
    expect(jwk.use).toBe("sig");
    expect(pubBytes.length).toBe(ML_DSA_65_PK_BYTES);

    const tp = await jwkThumbprint({ kty: "AKP", pub: jwk.pub, alg: "ML-DSA-65" });
    expect(tp).toBe(jwk.kid!);
  });
});

describe("Mode D — Inline ML-DSA-65 signature (verified BEFORE decode)", () => {
  test("signs and verifies with iss-kid via JWKS fetch (both native WebCrypto and WASM)", async () => {
    const issuer = await generateIssuer("clinic.example.org");
    const card = { codec: { id: 1 }, input: new Uint8Array([11, 22, 33, 44, 55]) };
    const signedBytes = await signCardInline({
      card,
      privateKey: issuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: issuer.iss, kidPrefix: await kidPrefix8(issuer.kid) },
    });

    const mockFetch = (async (input: RequestInfo | URL) => {
      if (String(input) === "https://clinic.example.org/.well-known/jwks.json") {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // Native WebCrypto
    const resNative = await verifyCardInline(signedBytes, { fetchFn: mockFetch });
    expect(resNative.valid).toBe(true);
    expect(resNative.iss).toBe("clinic.example.org");
    expect(resNative.kid).toBe(issuer.kid);
    expect(resNative.inner.input).toEqual(card.input);

    // Forced WASM verifier
    const resWasm = await verifyCardInline(signedBytes, { fetchFn: mockFetch, wasmBytes, forceWasm: true });
    expect(resWasm.valid).toBe(true);
    expect(resWasm.kid).toBe(issuer.kid);

    // Tampered inner card (re-packed with valid outer check, invalid signature) fails before decode
    const parsed = parseEnvelope(signedBytes);
    if (parsed.auth.kind !== "inline-sig") throw new Error("unreachable");
    const tamperedInner = parsed.inner.rawBody.slice();
    tamperedInner[tamperedInner.length - 1] ^= 0xff;
    const tamperedEnv = {
      auth: { ...parsed.auth, sigInput: new Uint8Array([...parsed.auth.sigInput.slice(0, -1), parsed.auth.sigInput.at(-1)! ^ 0xff]) },
      inner: { ...parsed.inner, rawBody: tamperedInner },
    };
    const badRes = await verifyCardInline(tamperedEnv, { jwks: issuer.jwks, wasmBytes, forceWasm: true });
    expect(badRes.valid).toBe(false);
  });

  test("signs and verifies with key-hint (8-byte pubkey hash)", async () => {
    const issuer = await generateIssuer();
    const card = { codec: { id: 7 }, input: new Uint8Array([9, 9, 9]) };
    const signedBytes = await signCardInline({
      card,
      privateKey: issuer.kp.privateKey,
      keyRef: { kind: "key-hint", hint: await keyHint8(issuer.pubBytes) },
    });

    const ok = await verifyCardInline(signedBytes, { jwks: issuer.jwks, wasmBytes, forceWasm: true });
    expect(ok.valid).toBe(true);

    // Wrong issuer JWKS fails
    const other = await generateIssuer("other.example.org");
    const wrong = await verifyCardInline(signedBytes, { jwks: other.jwks, wasmBytes, forceWasm: true });
    expect(wrong.valid).toBe(false);
  });
});

describe("Mode E — k-Anonymous ML-DSA-65-signed static hash buckets", () => {
  test("valid, tampered, revoked, expired, and issuer-mismatch buckets (native + WASM)", async () => {
    const issuer = await generateIssuer("hospital.example.org");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const card = { codec: { id: 1 }, input: new Uint8Array([1, 2, 3, 4, 5, 6]) };
    const rawBody = packInnerBody(card);
    const packed = packAuthHashCheck({ iss: issuer.iss, salt, inner: card });

    const hashHex = hex(await computeSaltedCardHash(salt, rawBody));
    const prefix = hashHex.slice(0, 2);

    const bucketPayload: HashBucketPayload = {
      iss: `https://${issuer.iss}`,
      prefix,
      iat: 1_700_000_000,
      exp: 2_000_000_000,
      hashes: [
        `${prefix}${"0".repeat(62)}`,
        hashHex,
        `${prefix}${"f".repeat(62)}`,
      ],
    };
    const bucketJws = await signHashBucket(bucketPayload, issuer.kp.privateKey, issuer.kid);

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `https://${issuer.iss}/.well-known/jwks.json`) {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      if (url === `https://${issuer.iss}/.well-known/shc2-hashes/${prefix}.json`) {
        return new Response(JSON.stringify({ jws: bucketJws }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // Valid (native)
    const okNative = await verifyCardOnlineHashBucket(packed, { fetchFn: mockFetch, now: 1_800_000_000 });
    expect(okNative.valid).toBe(true);
    expect(okNative.hashHex).toBe(hashHex);
    expect(okNative.prefix).toBe(prefix);

    // Valid (forced WASM)
    const okWasm = await verifyCardOnlineHashBucket(packed, {
      fetchFn: mockFetch,
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(okWasm.valid).toBe(true);

    // Expired bucket fails
    const expired = await verifyCardOnlineHashBucket(packed, {
      fetchFn: mockFetch,
      wasmBytes,
      forceWasm: true,
      now: 2_100_000_000,
    });
    expect(expired.valid).toBe(false);
    expect(expired.expired).toBe(true);

    // Tampered bucket JWS fails signature verification
    const parts = bucketJws.split(".");
    parts[2] = (parts[2]![0] === "A" ? "B" : "A") + parts[2]!.slice(1);
    const tamperedBucket = await verifyHashBucket(parts.join("."), issuer.jwks, hashHex, {
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(tamperedBucket.valid).toBe(false);
    expect(tamperedBucket.reason).toMatch(/signature invalid/);

    // Revoked card hash fails with revoked=true
    const revokedJws = await signHashBucket(
      { ...bucketPayload, revoked: [hashHex] },
      issuer.kp.privateKey,
      issuer.kid,
    );
    const revoked = await verifyHashBucket(revokedJws, issuer.jwks, hashHex, {
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(revoked.valid).toBe(false);
    expect(revoked.revoked).toBe(true);

    // Unlisted card hash fails membership check
    const unknownHex = `${prefix}${"a".repeat(62)}`;
    const missing = await verifyHashBucket(bucketJws, issuer.jwks, unknownHex, {
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(missing.valid).toBe(false);
    expect(missing.reason).toMatch(/not found/);
  });
});

describe("Mode F — SHLink-anchored ML-DSA-65 .smart-health-card with shc2_sha256 binding", () => {
  test("end-to-end: card -> shc2_sha256 -> ML-DSA-65 SHC -> SHL JWE -> resolve -> verify (native + WASM)", async () => {
    const issuer = await generateIssuer("lab.example.org");
    const fhirBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "pat-1" } }],
    };

    // 1. Offline compact card (unsigned Mode A/F)
    const cardBytes = pack({ codec: { id: 1 }, input: new Uint8Array([0x41, 0x42, 0x43, 0x44]) });
    const env = parseEnvelope(cardBytes);
    const binding = await computeShc2Binding(env.inner.rawBody);

    // 2. Issuer signs ML-DSA-65 SHC bound to the compact card via shc2_sha256
    const shcJws = await signShcMlDsa65({
      fhirBundle,
      iss: `https://${issuer.iss}`,
      kid: issuer.kid,
      privateKey: issuer.kp.privateKey,
      shc2Sha256: binding,
      nbf: 1_750_000_000,
    });

    // 3. Wrap .smart-health-card inside an encrypted SHL JWE
    const shlKey = crypto.getRandomValues(new Uint8Array(32));
    const shcFileBytes = new TextEncoder().encode(JSON.stringify({ verifiableCredential: [shcJws] }));
    const shlJwe = await encryptShlJwe(shcFileBytes, shlKey, "application/smart-health-card");

    const shl: ShlPayload = {
      url: `https://${issuer.iss}/shl/card-1`,
      key: b64uEncode(shlKey),
      flag: "U",
    };

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`https://${issuer.iss}/shl/card-1`)) {
        return new Response(shlJwe, { status: 200 });
      }
      if (url === `https://${issuer.iss}/.well-known/jwks.json`) {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // 4. Receiver resolves SHL and verifies ML-DSA-65 signature + shc2_sha256 binding
    const resolved = await resolveShl(shl, { fetchFn: mockFetch });
    expect(resolved.shcJwses.length).toBe(1);

    const verifiedNative = await verifyShcMlDsa65(resolved.shcJwses[0]!, {
      fetchFn: mockFetch,
      innerRawBody: env.inner.rawBody,
    });
    expect(verifiedNative.valid).toBe(true);
    expect(verifiedNative.shc2Bound).toBe(true);
    expect(verifiedNative.alg).toBe("ML-DSA-65");
    expect(verifiedNative.iss).toBe(`https://${issuer.iss}`);
    expect(verifiedNative.kid).toBe(issuer.kid);
    expect(verifiedNative.nbf).toBe(1_750_000_000);
    expect(verifiedNative.bundle).toEqual(fhirBundle);

    const verifiedWasm = await verifyShcMlDsa65(resolved.shcJwses[0]!, {
      fetchFn: mockFetch,
      expectedShc2Sha256: binding,
      wasmBytes,
      forceWasm: true,
    });
    expect(verifiedWasm.valid).toBe(true);
    expect(verifiedWasm.shc2Bound).toBe(true);

    // 5. Mismatched offline card fails shc2_sha256 binding check
    const otherBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0xff, 0xff]) });
    const unbound = await verifyShcMlDsa65(shcJws, {
      jwks: issuer.jwks,
      innerRawBody: otherBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(unbound.valid).toBe(false);
    expect(unbound.shc2Bound).toBe(false);
    expect(unbound.reason).toMatch(/shc2_sha256/);

    // 6. Tampered SHC JWS signature fails
    const parts = shcJws.split(".");
    parts[2] = (parts[2]![0] === "A" ? "B" : "A") + parts[2]!.slice(1);
    const badSig = await verifyShcMlDsa65(parts.join("."), {
      jwks: issuer.jwks,
      expectedShc2Sha256: binding,
      wasmBytes,
      forceWasm: true,
    });
    expect(badSig.valid).toBe(false);
    expect(badSig.reason).toMatch(/signature verification failed/);
  });
});
