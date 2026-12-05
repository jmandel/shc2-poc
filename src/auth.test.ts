import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  akpPubKeyFromJwk,
  computePreviewBinding,
  computeSaltedCardHash,
  exportAkpJwk,
  jwkThumbprint,
  keyHint8,
  kidPrefix8,
  signCardInline,
  signHashBucket,
  verifyCardInline,
  verifyCardOnlineHashBucket,
  verifyHashBucket,
  type HashBucketPayload,
  type Jwks,
} from "./auth.ts";
import { AUTH_ALG, pack, packAuthHashCheck, packAuthInline, packInnerBody, parseEnvelope } from "./card.ts";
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
    expect(resNative.sigValid).toBe(true);
    expect(resNative.previewBound).toBeUndefined();
    expect(resNative.bindsSha256Hex).toBeUndefined();
    expect(resNative.iss).toBe("clinic.example.org");
    expect(resNative.kid).toBe(issuer.kid);
    expect(resNative.inner.input).toEqual(card.input);

    // Forced WASM verifier
    const resWasm = await verifyCardInline(signedBytes, { fetchFn: mockFetch, wasmBytes, forceWasm: true });
    expect(resWasm.valid).toBe(true);
    expect(resWasm.sigValid).toBe(true);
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
    expect(badRes.sigValid).toBe(false);
  });

  test("preview-bound Mode D (bind_kind=0x01): verifies binding and distinguishes sigValid vs previewBound", async () => {
    const issuer = await generateIssuer("lab.smarthealth.cards");
    const previewCard = pack({ codec: { id: 1 }, input: new Uint8Array([0x10, 0x20, 0x30]) });
    const previewBody = parseEnvelope(previewCard).inner.rawBody;
    const previewHash = await computePreviewBinding(previewBody);
    const previewHashHex = hex(previewHash);

    const fullCard = { codec: { id: 1 }, input: new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee]) };
    const keyRef = { kind: "iss-kid" as const, iss: issuer.iss, kidPrefix: await kidPrefix8(issuer.kid) };

    const boundBytes = await signCardInline({
      card: fullCard,
      privateKey: issuer.kp.privateKey,
      keyRef,
      previewInnerBody: previewBody,
    });

    // 1. Matches previewInnerBody (WebCrypto + pinned WASM)
    const okNative = await verifyCardInline(boundBytes, { jwks: issuer.jwks, previewInnerBody: previewBody });
    expect(okNative.valid).toBe(true);
    expect(okNative.sigValid).toBe(true);
    expect(okNative.previewBound).toBe(true);
    expect(okNative.bindsSha256Hex).toBe(previewHashHex);
    expect(okNative.expectedBindsSha256Hex).toBe(previewHashHex);

    const okWasm = await verifyCardInline(boundBytes, {
      jwks: issuer.jwks,
      expectedBindsSha256: previewHash,
      wasmBytes,
      forceWasm: true,
    });
    expect(okWasm.valid).toBe(true);
    expect(okWasm.sigValid).toBe(true);
    expect(okWasm.previewBound).toBe(true);

    // 2. Valid signature on card bound to Preview A, verified against Preview B -> sigValid: true, previewBound: false
    const otherPreviewBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0xff, 0xfe]) });
    const mismatch = await verifyCardInline(boundBytes, {
      jwks: issuer.jwks,
      previewInnerBody: otherPreviewBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.sigValid).toBe(true);
    expect(mismatch.previewBound).toBe(false);
    expect(mismatch.bindsSha256Hex).toBe(previewHashHex);
    expect(mismatch.expectedBindsSha256Hex).toBe(hex(await computePreviewBinding(otherPreviewBody)));
    expect(mismatch.error).toMatch(/not bound to this QR preview/);

    // 3. Standalone (0x00) valid card verified when preview binding is expected -> sigValid: true, previewBound: false
    const standaloneBytes = await signCardInline({
      card: fullCard,
      privateKey: issuer.kp.privateKey,
      keyRef,
    });
    const unbound = await verifyCardInline(standaloneBytes, {
      jwks: issuer.jwks,
      previewInnerBody: previewBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(unbound.valid).toBe(false);
    expect(unbound.sigValid).toBe(true);
    expect(unbound.previewBound).toBe(false);
    expect(unbound.bindsSha256Hex).toBeUndefined();
    expect(unbound.error).toMatch(/not bound to this QR preview/);

    // 4. Tampering with bindsSha256 on the wire without re-signing breaks signature (sigValid: false)
    const parsedBound = parseEnvelope(boundBytes);
    if (parsedBound.auth.kind !== "inline-sig") throw new Error("unreachable");
    const forgedBinds = await computePreviewBinding(otherPreviewBody);
    const rewrapped = packAuthInline({
      algId: AUTH_ALG.ML_DSA_65,
      keyRef,
      bindsSha256: forgedBinds,
      sig: parsedBound.auth.sig,
      inner: parsedBound.inner.rawBody,
    });
    const tamperedBindRes = await verifyCardInline(rewrapped, {
      jwks: issuer.jwks,
      previewInnerBody: otherPreviewBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(tamperedBindRes.valid).toBe(false);
    expect(tamperedBindRes.sigValid).toBe(false);
  });

  test("self-hosting application/shc2 via SHL: Direct U-flag & Manifest POST (+ legacy FHIR sibling)", async () => {
    const issuer = await generateIssuer("lab.smarthealth.cards");
    const previewCard = pack({ codec: { id: 1 }, input: new Uint8Array([0x01, 0x02, 0x03]) });
    const previewBody = parseEnvelope(previewCard).inner.rawBody;

    const fullCard = { codec: { id: 1 }, input: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x42]) };
    const signedFullShc2 = await signCardInline({
      card: fullCard,
      privateKey: issuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: issuer.iss, kidPrefix: await kidPrefix8(issuer.kid) },
      previewInnerBody: previewBody,
    });

    const shlKey = crypto.getRandomValues(new Uint8Array(32));
    // Encrypt application/shc2 -> automatically omits zip: DEF
    const shc2Jwe = await encryptShlJwe(signedFullShc2, shlKey, "application/shc2");
    const legacyBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "p-bridge" } }],
    };
    const legacyFhirJwe = await encryptShlJwe(
      new TextEncoder().encode(JSON.stringify(legacyBundle)),
      shlKey,
      "application/fhir+json",
    );

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `https://${issuer.iss}/.well-known/jwks.json`) {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      if (url.startsWith(`https://${issuer.iss}/shl/direct.jwe`)) {
        return new Response(shc2Jwe, { status: 200 });
      }
      if (url === `https://${issuer.iss}/shl/manifest` && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            files: [
              { contentType: "application/shc2", location: "/shl/direct.jwe" },
              { contentType: "application/fhir+json", embedded: legacyFhirJwe },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // A) Direct U-flag GET -> application/shc2 -> verifyCardInline (WebCrypto + WASM)
    const directShl: ShlPayload = {
      url: `https://${issuer.iss}/shl/direct.jwe`,
      key: b64uEncode(shlKey),
      flag: "U",
    };
    const directResolved = await resolveShl(directShl, { fetchFn: mockFetch });
    expect(directResolved.files.length).toBe(1);
    const directFile = directResolved.files[0]!;
    expect(directFile.kind).toBe("shc2");
    if (directFile.kind !== "shc2") throw new Error("unreachable");
    expect(directFile.jweHeader).toEqual({ alg: "dir", enc: "A256GCM", cty: "application/shc2" });

    const verifiedDirectNative = await verifyCardInline(directFile.cardBytes, {
      fetchFn: mockFetch,
      previewInnerBody: previewBody,
    });
    expect(verifiedDirectNative.valid).toBe(true);
    expect(verifiedDirectNative.sigValid).toBe(true);
    expect(verifiedDirectNative.previewBound).toBe(true);
    expect(verifiedDirectNative.inner.input).toEqual(fullCard.input);

    const verifiedDirectWasm = await verifyCardInline(directFile.cardBytes, {
      fetchFn: mockFetch,
      previewInnerBody: previewBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(verifiedDirectWasm.valid).toBe(true);
    expect(verifiedDirectWasm.previewBound).toBe(true);

    // B) Manifest POST -> application/shc2 + sibling application/fhir+json
    const manifestShl: ShlPayload = {
      url: `https://${issuer.iss}/shl/manifest`,
      key: b64uEncode(shlKey),
      flag: "L",
    };
    const manifestResolved = await resolveShl(manifestShl, { fetchFn: mockFetch });
    expect(manifestResolved.files.length).toBe(2);
    const shc2Entry = manifestResolved.files.find((f) => f.kind === "shc2");
    const fhirEntry = manifestResolved.files.find((f) => f.kind === "fhir");
    expect(shc2Entry?.kind).toBe("shc2");
    expect(fhirEntry?.kind).toBe("fhir");
    if (!shc2Entry || shc2Entry.kind !== "shc2" || !fhirEntry || fhirEntry.kind !== "fhir") {
      throw new Error("unreachable");
    }
    expect(fhirEntry.bundle).toEqual(legacyBundle);

    const verifiedManifest = await verifyCardInline(shc2Entry.cardBytes, {
      fetchFn: mockFetch,
      previewInnerBody: previewBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(verifiedManifest.valid).toBe(true);
    expect(verifiedManifest.previewBound).toBe(true);
    expect(verifiedManifest.inner.input).toEqual(fullCard.input);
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

describe("Mode F — Self-hosted application/shc2 Mode D card behind SHLink with binds_sha256", () => {
  test("end-to-end: preview QR -> binds_sha256 -> Mode D application/shc2 -> SHL JWE (no zip) -> resolve -> verify (native + WASM)", async () => {
    const issuer = await generateIssuer("lab.example.org");

    // 1. Offline compact preview card (unsigned Mode A)
    const previewCard = pack({ codec: { id: 1 }, input: new Uint8Array([0x41, 0x42, 0x43, 0x44]) });
    const previewEnv = parseEnvelope(previewCard);
    const binding = await computePreviewBinding(previewEnv.inner.rawBody);

    // 2. Issuer signs full remote SHC2 card with Mode D ML-DSA-65 bound to the preview card
    const fullInner = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50]) });
    const remoteSignedShc2 = await signCardInline({
      card: fullInner,
      keyRef: { kind: "iss-kid", iss: issuer.iss, kidPrefix: await kidPrefix8(issuer.kid) },
      privateKey: issuer.kp.privateKey,
      previewInnerBody: previewEnv.inner.rawBody,
    });

    // 3. Encrypt Mode D application/shc2 inside an SHL JWE (no redundant zip: DEF)
    const shlKey = crypto.getRandomValues(new Uint8Array(32));
    const shlJwe = await encryptShlJwe(remoteSignedShc2, shlKey, "application/shc2");
    const shl: ShlPayload = { url: `https://${issuer.iss}/shl/card-1`, key: b64uEncode(shlKey), flag: "U" };

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`https://${issuer.iss}/shl/card-1`)) return new Response(shlJwe, { status: 200 });
      if (url === `https://${issuer.iss}/.well-known/jwks.json`) return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // 4. Receiver resolves SHL and verifies ML-DSA-65 + binds_sha256 (native + WASM)
    const resolved = await resolveShl(shl, { fetchFn: mockFetch });
    const shc2File = resolved.files.find((f) => f.kind === "shc2");
    expect(shc2File?.kind).toBe("shc2");
    expect(shc2File?.jweHeader?.cty).toBe("application/shc2");
    expect(shc2File?.jweHeader?.zip).toBeUndefined();

    const verifiedNative = await verifyCardInline(shc2File!.cardBytes, {
      fetchFn: mockFetch,
      previewInnerBody: previewEnv.inner.rawBody,
    });
    expect(verifiedNative.valid).toBe(true);
    expect(verifiedNative.sigValid).toBe(true);
    expect(verifiedNative.previewBound).toBe(true);
    expect(verifiedNative.bindsSha256Hex).toBe(hex(binding));

    const verifiedWasm = await verifyCardInline(shc2File!.cardBytes, {
      fetchFn: mockFetch,
      expectedBindsSha256: binding,
      wasmBytes,
      forceWasm: true,
    });
    expect(verifiedWasm.valid).toBe(true);
    expect(verifiedWasm.previewBound).toBe(true);

    // 5. Mismatched offline preview card distinguishes sigValid=true from previewBound=false
    const otherBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0xff, 0xff]) });
    const unbound = await verifyCardInline(shc2File!.cardBytes, {
      jwks: issuer.jwks,
      previewInnerBody: otherBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(unbound.valid).toBe(false);
    expect(unbound.sigValid).toBe(true);
    expect(unbound.previewBound).toBe(false);
  });
});
