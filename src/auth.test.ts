import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  akpPubKeyFromJwk,
  computePreviewBinding,
  computeSaltedCardHash,
  DEFAULT_ALLOWED_BUCKET_ALGS,
  DEFAULT_ALLOWED_LINKED_ALGS,
  ecPubKeyBytesFromJwk,
  exportAkpJwk,
  exportEcJwk,
  findJwkForKeyRef,
  findJwksForKeyRef,
  HASH_BUCKET_JWS_TYP,
  jwkThumbprint,
  keyHint8,
  kidPrefix8,
  MAX_KEY_CANDIDATES,
  normalizeIssUrl,
  signCardInline,
  signHashBucket,
  verifyCardInline,
  verifyCardOnlineHashBucket,
  verifyEs384,
  verifyHashBucket,
  type AkpJwk,
  type EcJwk,
  type HashBucketPayload,
  type Jwks,
} from "./auth.ts";
import {
  AUTH_ALG,
  ES384_PK_BYTES,
  ES384_SIG_BYTES,
  pack,
  packAuthHashCheck,
  packAuthInline,
  packInnerBody,
  parseEnvelope,
} from "./card.ts";
import { hex } from "./host.ts";
import { b64uEncode, encryptShlJwe, resolveShl, type EmbeddedLink } from "./shl.ts";
import { ML_DSA_65_PK_BYTES } from "../verify/verifier.ts";

const wasmBytes = new Uint8Array(readFileSync(new URL("../verify/ml-dsa-65.wasm", import.meta.url)));

async function generateIssuer(iss = "issuer.example.org") {
  const kp = (await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await exportAkpJwk(kp.publicKey);
  const jwks: Jwks = { keys: [jwk] };
  const pubBytes = akpPubKeyFromJwk(jwk);
  return { iss, kp, jwk, jwks, pubBytes, kid: jwk.kid! };
}

async function signRawJws(
  headerObj: Record<string, unknown>,
  payloadObj: Record<string, unknown>,
  privateKey: CryptoKey,
): Promise<string> {
  const enc = new TextEncoder();
  const h = b64uEncode(enc.encode(JSON.stringify(headerObj)));
  const p = b64uEncode(enc.encode(JSON.stringify(payloadObj)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, privateKey, enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64uEncode(sig)}`;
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

describe("Signed cards — Inline ML-DSA-65 signature (verified BEFORE decode)", () => {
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
    });

    // Native WebCrypto
    const resNative = await verifyCardInline(signedBytes, { fetchFn: mockFetch });
    expect(resNative.valid).toBe(true);
    expect(resNative.status).toBe("ok");
    expect(resNative.sigValid).toBe(true);
    expect(resNative.algName).toBe("ML-DSA-65");
    expect(resNative.postQuantum).toBe(true);
    expect(resNative.previewBound).toBeUndefined();
    expect(resNative.bindsSha256Hex).toBeUndefined();
    expect(resNative.iss).toBe("clinic.example.org");
    expect(resNative.kid).toBe(issuer.kid);
    expect(resNative.inner.input).toEqual(card.input);

    // Forced WASM verifier
    const resWasm = await verifyCardInline(signedBytes, { fetchFn: mockFetch, wasmBytes, forceWasm: true });
    expect(resWasm.valid).toBe(true);
    expect(resWasm.status).toBe("ok");
    expect(resWasm.sigValid).toBe(true);
    expect(resWasm.algName).toBe("ML-DSA-65");
    expect(resWasm.postQuantum).toBe(true);
    expect(resWasm.kid).toBe(issuer.kid);

    // Tampered inner card (re-packed with valid outer check, invalid signature) fails with status: "bad-sig"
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
    expect(badRes.status).toBe("bad-sig");
    expect(badRes.sigValid).toBe(false);

    // Unreachable JWKS returns status: "unreachable"
    const offlineFetch = (async () => {
      throw new Error("network down");
    });
    const unreachableRes = await verifyCardInline(signedBytes, { fetchFn: offlineFetch });
    expect(unreachableRes.valid).toBe(false);
    expect(unreachableRes.status).toBe("unreachable");
    expect(unreachableRes.sigValid).toBe(false);

    // Unsupported alg_id returns status: "unsupported-alg"
    const es256Card = packAuthInline({
      algId: AUTH_ALG.ES256,
      keyRef: { kind: "key-hint", hint: new Uint8Array(8).fill(1) },
      sig: new Uint8Array(64).fill(2),
      inner: card,
    });
    const unsupRes = await verifyCardInline(es256Card, { jwks: issuer.jwks });
    expect(unsupRes.valid).toBe(false);
    expect(unsupRes.status).toBe("unsupported-alg");
  });

  test("Finding #8: matches key_ref strictly by declared kind and checks jwksIssuer", async () => {
    const issuer = await generateIssuer("clinic.example.org");
    const card = { codec: { id: 1 }, input: new Uint8Array([1, 2, 3]) };
    const pubHint = await keyHint8(issuer.pubBytes);
    const kidPref = await kidPrefix8(issuer.kid);

    // 1. iss-kid carrying keyHint8(pub) MUST NOT match a JWK whose kidPrefix8(kid) differs!
    const wrongIssKidCard = await signCardInline({
      card,
      privateKey: issuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: issuer.iss, kidPrefix: pubHint },
    });
    const resWrongIssKid = await verifyCardInline(wrongIssKidCard, { jwks: issuer.jwks });
    expect(resWrongIssKid.valid).toBe(false);
    expect(resWrongIssKid.status).toBe("key-not-found");

    // 2. key-hint carrying kidPrefix8(kid) MUST NOT match a JWK whose keyHint8(pub) differs!
    const wrongKeyHintCard = await signCardInline({
      card,
      privateKey: issuer.kp.privateKey,
      keyRef: { kind: "key-hint", hint: kidPref },
    });
    const resWrongKeyHint = await verifyCardInline(wrongKeyHintCard, { jwks: issuer.jwks });
    expect(resWrongKeyHint.valid).toBe(false);
    expect(resWrongKeyHint.status).toBe("key-not-found");

    // 3. Valid iss-kid succeeds when jwksIssuer matches (ignoring scheme/trailing slash) and fails on mismatch!
    const validIssKidCard = await signCardInline({
      card,
      privateKey: issuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: issuer.iss, kidPrefix: kidPref },
    });
    const okMatchedIss = await verifyCardInline(validIssKidCard, {
      jwks: issuer.jwks,
      jwksIssuer: "https://clinic.example.org/",
    });
    expect(okMatchedIss.valid).toBe(true);
    expect(okMatchedIss.status).toBe("ok");

    const badMismatchedIss = await verifyCardInline(validIssKidCard, {
      jwks: issuer.jwks,
      jwksIssuer: "https://other.example.org",
    });
    expect(badMismatchedIss.valid).toBe(false);
    expect(badMismatchedIss.status).toBe("key-not-found");
    expect(badMismatchedIss.reason).toMatch(/JWKS issuer/);
  });

  test("card-bound signed card (bind_kind=0x01): verifies binding and distinguishes sigValid vs previewBound", async () => {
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
    expect(okNative.status).toBe("ok");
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
    expect(okWasm.status).toBe("ok");
    expect(okWasm.sigValid).toBe(true);
    expect(okWasm.previewBound).toBe(true);

    // 2. Valid signature on card bound to Card A, verified against Card B -> status: "unbound"
    const otherPreviewBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0xff, 0xfe]) });
    const mismatch = await verifyCardInline(boundBytes, {
      jwks: issuer.jwks,
      previewInnerBody: otherPreviewBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.status).toBe("unbound");
    expect(mismatch.sigValid).toBe(true);
    expect(mismatch.previewBound).toBe(false);
    expect(mismatch.bindsSha256Hex).toBe(previewHashHex);
    expect(mismatch.expectedBindsSha256Hex).toBe(hex(await computePreviewBinding(otherPreviewBody)));
    expect(mismatch.error).toMatch(/not bound to this QR preview/);

    // 3. Standalone (0x00) valid card verified when binding is expected -> status: "unbound"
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
    expect(unbound.status).toBe("unbound");
    expect(unbound.sigValid).toBe(true);
    expect(unbound.previewBound).toBe(false);
    expect(unbound.bindsSha256Hex).toBeUndefined();
    expect(unbound.error).toMatch(/not bound to this QR preview/);

    // 4. Tampering with bindsSha256 on the wire without re-signing breaks signature (status: "bad-sig")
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
    expect(tamperedBindRes.status).toBe("bad-sig");
    expect(tamperedBindRes.sigValid).toBe(false);
  });

  test("linked record application/shc2 via SHL: Direct U-flag & Manifest POST (+ legacy FHIR sibling)", async () => {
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
    });

    // A) Direct U-flag GET -> application/shc2 -> verifyCardInline (WebCrypto + WASM)
    const directShl: EmbeddedLink = {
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
    expect(verifiedDirectNative.status).toBe("ok");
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
    const manifestShl: EmbeddedLink = {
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
    expect(ok.status).toBe("ok");

    // Wrong issuer JWKS fails with status: "key-not-found"
    const other = await generateIssuer("other.example.org");
    const wrong = await verifyCardInline(signedBytes, { jwks: other.jwks, wasmBytes, forceWasm: true });
    expect(wrong.valid).toBe(false);
    expect(wrong.status).toBe("key-not-found");
  });
});

describe("Hash-listed cards — ML-DSA-65-signed static hash buckets", () => {
  test("supports explicit 4-hex prefix and handles valid, tampered, revoked, expired, unlisted, unreachable, and 2-hex override", async () => {
    const issuer = await generateIssuer("hospital.example.org");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const card = { codec: { id: 1 }, input: new Uint8Array([1, 2, 3, 4, 5, 6]) };
    const rawBody = packInnerBody(card);
    const packed = packAuthHashCheck({ iss: issuer.iss, salt, inner: card });

    const hashHex = hex(await computeSaltedCardHash(salt, rawBody));
    const prefix4 = hashHex.slice(0, 4);
    const prefix2 = hashHex.slice(0, 2);

    const bucketPayload: HashBucketPayload = {
      iss: `https://${issuer.iss}`,
      prefix: prefix4,
      iat: 1_700_000_000,
      exp: 2_000_000_000,
      hashes: [
        `${prefix4}${"0".repeat(60)}`,
        hashHex,
        `${prefix4}${"f".repeat(60)}`,
      ],
    };
    const bucketJws4 = await signHashBucket(bucketPayload, issuer.kp.privateKey, issuer.kid);
    const bucketJws2 = await signHashBucket(
      { ...bucketPayload, prefix: prefix2, hashes: [hashHex] },
      issuer.kp.privateKey,
      issuer.kid,
    );

    const fetchedUrls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === `https://${issuer.iss}/.well-known/jwks.json`) {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      if (url === `https://${issuer.iss}/.well-known/shc2-hashes/${prefix4}.json`) {
        return new Response(JSON.stringify({ jws: bucketJws4 }), { status: 200 });
      }
      if (url === `https://${issuer.iss}/.well-known/shc2-hashes/${prefix2}.json`) {
        return new Response(JSON.stringify({ jws: bucketJws2 }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    // Explicit four-digit deployment
    const okNative = await verifyCardOnlineHashBucket(packed, { fetchFn: mockFetch, prefixLen: 4, now: 1_800_000_000 });
    expect(okNative.valid).toBe(true);
    expect(okNative.status).toBe("ok");
    expect(okNative.hashHex).toBe(hashHex);
    expect(okNative.prefix).toBe(prefix4);
    expect(fetchedUrls).toContain(`https://${issuer.iss}/.well-known/shc2-hashes/${prefix4}.json`);

    // Explicit prefixLen: 2 override still works
    const okPrefix2 = await verifyCardOnlineHashBucket(packed, {
      fetchFn: mockFetch,
      prefixLen: 2,
      now: 1_800_000_000,
    });
    expect(okPrefix2.valid).toBe(true);
    expect(okPrefix2.status).toBe("ok");
    expect(okPrefix2.prefix).toBe(prefix2);

    const whole = await signHashBucket({ ...bucketPayload, prefix: "" }, issuer.kp.privateKey, issuer.kid);
    const requests: string[] = [];
    const localList = async (url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(url));
      expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
      return new Response(whole);
    };
    const offline = { fetchFn: localList, jwks: issuer.jwks, jwksIssuer: issuer.iss };
    expect((await verifyCardOnlineHashBucket(packed, offline)).valid).toBe(true);
    for (const prefixLen of [64, -1, 3, 1.5, NaN]) {
      await expect(verifyCardOnlineHashBucket(packed, { ...offline, prefixLen })).rejects.toThrow(/prefixLen/);
    }
    expect((await verifyCardOnlineHashBucket(packed, { ...offline, allowedBucketAlgs: [] })).status).toBe("unsupported-alg");
    expect(requests).toEqual([`https://${issuer.iss}/.well-known/shc2-hashes/all.json`]);
    expect((await verifyHashBucket(whole, issuer.jwks, hashHex, { now: bucketPayload.iat - 1 })).valid).toBe(false);
    expect((await verifyHashBucket(whole, issuer.jwks, hashHex, { now: bucketPayload.exp })).expired).toBe(true);
    expect((await verifyHashBucket(whole, issuer.jwks, hashHex, { expectedPrefix: prefix2 })).valid).toBe(false);
    const malformed = await signHashBucket({ ...bucketPayload, revoked: ["bad"] }, issuer.kp.privateKey, issuer.kid);
    expect((await verifyHashBucket(malformed, issuer.jwks, hashHex)).valid).toBe(false);

    // Valid (forced WASM)
    const okWasm = await verifyCardOnlineHashBucket(packed, {
      fetchFn: mockFetch,
      prefixLen: 4,
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(okWasm.valid).toBe(true);
    expect(okWasm.status).toBe("ok");

    // Expired bucket fails with status: "bad-list-sig"
    const expired = await verifyCardOnlineHashBucket(packed, {
      fetchFn: mockFetch,
      prefixLen: 4,
      wasmBytes,
      forceWasm: true,
      now: 2_100_000_000,
    });
    expect(expired.valid).toBe(false);
    expect(expired.status).toBe("bad-list-sig");
    expect(expired.expired).toBe(true);

    // Tampered bucket JWS fails signature verification with status: "bad-list-sig"
    const parts = bucketJws4.split(".");
    parts[2] = (parts[2]![0] === "A" ? "B" : "A") + parts[2]!.slice(1);
    const tamperedBucket = await verifyHashBucket(parts.join("."), issuer.jwks, hashHex, {
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(tamperedBucket.valid).toBe(false);
    expect(tamperedBucket.status).toBe("bad-list-sig");
    expect(tamperedBucket.reason).toMatch(/signature invalid/);

    // Revoked card hash fails with status: "revoked"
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
    expect(revoked.status).toBe("revoked");
    expect(revoked.revoked).toBe(true);

    // Unlisted card hash fails membership check with status: "not-listed"
    const unknownHex = `${prefix4}${"a".repeat(60)}`;
    const missing = await verifyHashBucket(bucketJws4, issuer.jwks, unknownHex, {
      wasmBytes,
      forceWasm: true,
      now: 1_800_000_000,
    });
    expect(missing.valid).toBe(false);
    expect(missing.status).toBe("not-listed");
    expect(missing.reason).toMatch(/not found/);

    // Bucket 404 (while JWKS succeeds) -> status: "not-listed"
    const notFoundFetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/jwks.json")) {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    const missingBucket = await verifyCardOnlineHashBucket(packed, { fetchFn: notFoundFetch });
    expect(missingBucket.valid).toBe(false);
    expect(missingBucket.status).toBe("not-listed");

    // Offline / network error -> status: "unreachable"
    const offlineFetch = (async () => {
      throw new Error("offline");
    });
    const offlineRes = await verifyCardOnlineHashBucket(packed, { fetchFn: offlineFetch });
    expect(offlineRes.valid).toBe(false);
    expect(offlineRes.status).toBe("unreachable");

    // jwksIssuer mismatch rejects
    const badJwksIss = await verifyCardOnlineHashBucket(packed, {
      fetchFn: mockFetch,
      jwks: issuer.jwks,
      jwksIssuer: "evil.example.org",
    });
    expect(badJwksIss.valid).toBe(false);
    expect(badJwksIss.status).toBe("bad-list-sig");
    expect(badJwksIss.reason).toMatch(/JWKS issuer/);
  });

  test("Finding #8: rejects missing/invalid typ, iss, prefix, iat, and issuer mismatch unconditionally", async () => {
    const issuer = await generateIssuer("hospital.example.org");
    const salt = new Uint8Array(16).fill(0x22);
    const card = { codec: { id: 1 }, input: new Uint8Array([9, 8, 7]) };
    const packed = packAuthHashCheck({ iss: issuer.iss, salt, inner: card });
    const hashHex = hex(await computeSaltedCardHash(salt, packInnerBody(card)));
    const prefix = hashHex.slice(0, 4);

    const goodHeader = { alg: "ML-DSA-65", typ: HASH_BUCKET_JWS_TYP, kid: issuer.kid };
    const goodPayload = {
      iss: `https://${issuer.iss}`,
      prefix,
      iat: 1_700_000_000,
      hashes: [hashHex],
    };

    // 1. Missing typ
    const noTypJws = await signRawJws({ alg: "ML-DSA-65", kid: issuer.kid }, goodPayload, issuer.kp.privateKey);
    const rNoTyp = await verifyHashBucket(noTypJws, issuer.jwks, hashHex);
    expect(rNoTyp.valid).toBe(false);
    expect(rNoTyp.status).toBe("bad-list-sig");
    expect(rNoTyp.reason).toMatch(/typ/);

    // 2. Wrong typ
    const badTypJws = await signRawJws({ alg: "ML-DSA-65", typ: "JWT", kid: issuer.kid }, goodPayload, issuer.kp.privateKey);
    const rBadTyp = await verifyHashBucket(badTypJws, issuer.jwks, hashHex);
    expect(rBadTyp.valid).toBe(false);
    expect(rBadTyp.status).toBe("bad-list-sig");
    expect(rBadTyp.reason).toMatch(/typ/);

    // 3. Missing iss (must be rejected even via verifyCardOnlineHashBucket!)
    const { iss: _omitIss, ...noIssPayload } = goodPayload;
    const noIssJws = await signRawJws(goodHeader, noIssPayload, issuer.kp.privateKey);
    const rNoIss = await verifyHashBucket(noIssJws, issuer.jwks, hashHex, { expectedIss: issuer.iss });
    expect(rNoIss.valid).toBe(false);
    expect(rNoIss.status).toBe("bad-list-sig");
    expect(rNoIss.reason).toMatch(/iss/);

    const rNoIssOnline = await verifyCardOnlineHashBucket(packed, {
      jwks: issuer.jwks,
      fetchFn: (async () => new Response(JSON.stringify({ jws: noIssJws }), { status: 200 })),
    });
    expect(rNoIssOnline.valid).toBe(false);
    expect(rNoIssOnline.status).toBe("bad-list-sig");
    expect(rNoIssOnline.reason).toMatch(/iss/);

    // 4. Missing prefix
    const { prefix: _omitPrefix, ...noPrefixPayload } = goodPayload;
    const noPrefixJws = await signRawJws(goodHeader, noPrefixPayload, issuer.kp.privateKey);
    const rNoPrefix = await verifyHashBucket(noPrefixJws, issuer.jwks, hashHex, { expectedPrefix: prefix });
    expect(rNoPrefix.valid).toBe(false);
    expect(rNoPrefix.status).toBe("bad-list-sig");
    expect(rNoPrefix.reason).toMatch(/prefix/);

    // 5. Prefix shorter than expectedPrefix (e.g. 2-hex bucket served at 4-hex URL)
    const shortPrefixJws = await signRawJws(
      goodHeader,
      { ...goodPayload, prefix: hashHex.slice(0, 2) },
      issuer.kp.privateKey,
    );
    const rShortPrefix = await verifyHashBucket(shortPrefixJws, issuer.jwks, hashHex, { expectedPrefix: prefix });
    expect(rShortPrefix.valid).toBe(false);
    expect(rShortPrefix.status).toBe("bad-list-sig");
    expect(rShortPrefix.reason).toMatch(/does not match expected prefix/);

    // 6. Missing iat
    const { iat: _omitIat, ...noIatPayload } = goodPayload;
    const noIatJws = await signRawJws(goodHeader, noIatPayload, issuer.kp.privateKey);
    const rNoIat = await verifyHashBucket(noIatJws, issuer.jwks, hashHex);
    expect(rNoIat.valid).toBe(false);
    expect(rNoIat.status).toBe("bad-list-sig");
    expect(rNoIat.reason).toMatch(/iat/);

    // 7. Non-integer iat
    const floatIatJws = await signRawJws(goodHeader, { ...goodPayload, iat: 1700000000.5 }, issuer.kp.privateKey);
    const rFloatIat = await verifyHashBucket(floatIatJws, issuer.jwks, hashHex);
    expect(rFloatIat.valid).toBe(false);
    expect(rFloatIat.status).toBe("bad-list-sig");
    expect(rFloatIat.reason).toMatch(/iat/);

    // 8. Wrong issuer
    const wrongIssJws = await signRawJws(
      goodHeader,
      { ...goodPayload, iss: "https://impostor.example.org" },
      issuer.kp.privateKey,
    );
    const rWrongIss = await verifyCardOnlineHashBucket(packed, {
      jwks: issuer.jwks,
      fetchFn: (async () => new Response(JSON.stringify({ jws: wrongIssJws }), { status: 200 })),
    });
    expect(rWrongIss.valid).toBe(false);
    expect(rWrongIss.status).toBe("bad-list-sig");
    expect(rWrongIss.reason).toMatch(/does not match card issuer/);
  });
});

describe("Bound linked record — application/shc2 signed card behind embedded link with binds_sha256", () => {
  test("end-to-end: card -> binds_sha256 -> signed application/shc2 -> SHL JWE (no zip) -> resolve -> verify (native + WASM)", async () => {
    const issuer = await generateIssuer("lab.example.org");

    // 1. Offline compact summary card (unsigned)
    const previewCard = pack({ codec: { id: 1 }, input: new Uint8Array([0x41, 0x42, 0x43, 0x44]) });
    const previewEnv = parseEnvelope(previewCard);
    const binding = await computePreviewBinding(previewEnv.inner.rawBody);

    // 2. Issuer signs full remote SHC2 card with ML-DSA-65 bound to the scanned card
    const fullInner = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50]) });
    const remoteSignedShc2 = await signCardInline({
      card: fullInner,
      keyRef: { kind: "iss-kid", iss: issuer.iss, kidPrefix: await kidPrefix8(issuer.kid) },
      privateKey: issuer.kp.privateKey,
      previewInnerBody: previewEnv.inner.rawBody,
    });

    // 3. Encrypt signed application/shc2 inside an SHL JWE (no redundant zip: DEF)
    const shlKey = crypto.getRandomValues(new Uint8Array(32));
    const shlJwe = await encryptShlJwe(remoteSignedShc2, shlKey, "application/shc2");
    const shl: EmbeddedLink = { url: `https://${issuer.iss}/shl/card-1`, key: b64uEncode(shlKey), flag: "U" };

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`https://${issuer.iss}/shl/card-1`)) return new Response(shlJwe, { status: 200 });
      if (url === `https://${issuer.iss}/.well-known/jwks.json`) return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      return new Response("not found", { status: 404 });
    });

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
    expect(verifiedNative.status).toBe("ok");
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
    expect(verifiedWasm.status).toBe("ok");
    expect(verifiedWasm.previewBound).toBe(true);

    // 5. Mismatched scanned card distinguishes sigValid=true from previewBound=false (status: "unbound")
    const otherBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([0xff, 0xff]) });
    const unbound = await verifyCardInline(shc2File!.cardBytes, {
      jwks: issuer.jwks,
      previewInnerBody: otherBody,
      wasmBytes,
      forceWasm: true,
    });
    expect(unbound.valid).toBe(false);
    expect(unbound.status).toBe("unbound");
    expect(unbound.sigValid).toBe(true);
    expect(unbound.previewBound).toBe(false);
  });
});

async function generateEs384Issuer(iss = "issuer.example.org") {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
  const jwk = await exportEcJwk(kp.publicKey);
  const jwks: Jwks = { keys: [jwk] };
  const pubBytes = ecPubKeyBytesFromJwk(jwk);
  return { iss, kp, jwk, jwks, pubBytes, kid: jwk.kid! };
}

describe("ES384 (AUTH_ALG.ES384 = 4, ECDSA P-384 / SHA-384 — classical transitional)", () => {
  test("exportEcJwk computes RFC 7638 thumbprint kid and ecPubKeyBytesFromJwk returns 97-byte SEC1", async () => {
    const { kp, jwk, pubBytes } = await generateEs384Issuer();
    expect(jwk.kty).toBe("EC");
    expect(jwk.crv).toBe("P-384");
    expect(jwk.alg).toBe("ES384");
    expect(jwk.use).toBe("sig");

    const tp = await jwkThumbprint({ kty: "EC", y: jwk.y, crv: "P-384", x: jwk.x });
    expect(tp).toBe(jwk.kid!);

    expect(pubBytes.length).toBe(ES384_PK_BYTES);
    expect(pubBytes[0]).toBe(0x04);
    const rawWebCrypto = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    expect(pubBytes).toEqual(rawWebCrypto);

    // Custom kid override is preserved
    const custom = await exportEcJwk(kp.publicKey, "custom-p384-kid");
    expect(custom.kid).toBe("custom-p384-kid");

    // Rejects wrong coordinate lengths
    expect(() =>
      ecPubKeyBytesFromJwk({ kty: "EC", crv: "P-384", x: b64uEncode(new Uint8Array(32)), y: jwk.y }),
    ).toThrow(/48 bytes/);
    expect(() =>
      ecPubKeyBytesFromJwk({ kty: "EC", crv: "P-384", x: jwk.x, y: b64uEncode(new Uint8Array(47)) }),
    ).toThrow(/48 bytes/);
  });

  test("signs and verifies ES384 with iss-kid from a mixed AKP + EC JWKS", async () => {
    const pqIssuer = await generateIssuer("clinic.example.org");
    const ecIssuer = await generateEs384Issuer("clinic.example.org");
    const mixedJwks: Jwks = { keys: [pqIssuer.jwk, ecIssuer.jwk] };

    const card = { codec: { id: 1 }, input: new Uint8Array([10, 20, 30, 40, 50]) };

    const es384Signed = await signCardInline({
      card,
      algId: AUTH_ALG.ES384,
      privateKey: ecIssuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: ecIssuer.iss, kidPrefix: await kidPrefix8(ecIssuer.kid) },
    });
    const parsedEs384 = parseEnvelope(es384Signed);
    expect(parsedEs384.auth.kind).toBe("inline-sig");
    if (parsedEs384.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(parsedEs384.auth.algId).toBe(AUTH_ALG.ES384);
    expect(parsedEs384.auth.sig.length).toBe(ES384_SIG_BYTES);

    const mockFetch = (async (input: RequestInfo | URL) => {
      if (String(input) === "https://clinic.example.org/.well-known/jwks.json") {
        return new Response(JSON.stringify(mixedJwks), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const es384Res = await verifyCardInline(es384Signed, { fetchFn: mockFetch });
    expect(es384Res.valid).toBe(true);
    expect(es384Res.status).toBe("ok");
    expect(es384Res.sigValid).toBe(true);
    expect(es384Res.algId).toBe(AUTH_ALG.ES384);
    expect(es384Res.algName).toBe("ES384");
    expect(es384Res.postQuantum).toBe(false);
    expect(es384Res.iss).toBe("clinic.example.org");
    expect(es384Res.kid).toBe(ecIssuer.kid);
    expect(es384Res.inner.input).toEqual(card.input);

    // ML-DSA-65 card also verifies from the exact same mixed JWKS with postQuantum: true
    const pqSigned = await signCardInline({
      card,
      algId: AUTH_ALG.ML_DSA_65,
      privateKey: pqIssuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: pqIssuer.iss, kidPrefix: await kidPrefix8(pqIssuer.kid) },
    });
    const pqRes = await verifyCardInline(pqSigned, { jwks: mixedJwks });
    expect(pqRes.valid).toBe(true);
    expect(pqRes.status).toBe("ok");
    expect(pqRes.algName).toBe("ML-DSA-65");
    expect(pqRes.postQuantum).toBe(true);

    // Cross-algorithm isolation: EC JWK cannot satisfy ML-DSA-65, AKP JWK cannot satisfy ES384
    const ecOnlyRes = await verifyCardInline(pqSigned, { jwks: ecIssuer.jwks });
    expect(ecOnlyRes.valid).toBe(false);
    expect(ecOnlyRes.status).toBe("key-not-found");

    const pqOnlyRes = await verifyCardInline(es384Signed, { jwks: pqIssuer.jwks });
    expect(pqOnlyRes.valid).toBe(false);
    expect(pqOnlyRes.status).toBe("key-not-found");

    // EC JWK with omitted `alg` still matches ES384; EC JWK with `alg: "ES256"` does NOT
    const { alg: _omittedAlg, ...ecNoAlg } = ecIssuer.jwk;
    const noAlgRes = await verifyCardInline(es384Signed, { jwks: { keys: [ecNoAlg as EcJwk] } });
    expect(noAlgRes.valid).toBe(true);
    expect(noAlgRes.status).toBe("ok");

    const wrongAlgEc: EcJwk = { ...ecIssuer.jwk, alg: "ES256" };
    const wrongAlgRes = await verifyCardInline(es384Signed, { jwks: { keys: [wrongAlgEc] } });
    expect(wrongAlgRes.valid).toBe(false);
    expect(wrongAlgRes.status).toBe("key-not-found");
  });

  test("signs and verifies ES384 with key-hint, direct publicKeyBytes, and verifyEs384 inputs", async () => {
    const ecIssuer = await generateEs384Issuer("qr.example.org");
    const pqIssuer = await generateIssuer("qr.example.org");
    const mixedJwks: Jwks = { keys: [pqIssuer.jwk, ecIssuer.jwk] };
    const card = { codec: { id: 1 }, input: new Uint8Array([7, 8, 9, 10]) };

    const hint = await keyHint8(ecIssuer.pubBytes);
    const signed = await signCardInline({
      card,
      algId: AUTH_ALG.ES384,
      privateKey: ecIssuer.kp.privateKey,
      keyRef: { kind: "key-hint", hint },
    });

    // Via mixed JWKS using key-hint
    const resJwks = await verifyCardInline(signed, { jwks: mixedJwks });
    expect(resJwks.valid).toBe(true);
    expect(resJwks.status).toBe("ok");
    expect(resJwks.algName).toBe("ES384");
    expect(resJwks.postQuantum).toBe(false);
    expect(resJwks.kid).toBe(ecIssuer.kid);

    // Via direct 97-byte SEC1 publicKeyBytes
    const resDirect = await verifyCardInline(signed, { publicKeyBytes: ecIssuer.pubBytes });
    expect(resDirect.valid).toBe(true);
    expect(resDirect.status).toBe("ok");
    expect(resDirect.algName).toBe("ES384");
    expect(resDirect.postQuantum).toBe(false);

    // Direct verifyEs384 accepts CryptoKey, EcJwk, and 97-byte SEC1 Uint8Array
    const parsed = parseEnvelope(signed);
    if (parsed.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(await verifyEs384(ecIssuer.kp.publicKey, parsed.auth.sigInput, parsed.auth.sig)).toBe(true);
    expect(await verifyEs384(ecIssuer.jwk, parsed.auth.sigInput, parsed.auth.sig)).toBe(true);
    expect(await verifyEs384(ecIssuer.pubBytes, parsed.auth.sigInput, parsed.auth.sig)).toBe(true);

    // Strict keyRef.kind matching (Finding #8) preserved for ES384
    const kidPref = await kidPrefix8(ecIssuer.kid);
    expect(await findJwkForKeyRef(mixedJwks, { kind: "iss-kid", iss: ecIssuer.iss, kidPrefix: hint }, AUTH_ALG.ES384)).toBeNull();
    expect(await findJwkForKeyRef(mixedJwks, { kind: "key-hint", hint: kidPref }, AUTH_ALG.ES384)).toBeNull();
    expect(await findJwkForKeyRef(mixedJwks, { kind: "key-hint", hint }, AUTH_ALG.ES384)).toEqual(ecIssuer.jwk);
  });

  test("ES384 card-bound (bind_kind = 0x01) verification and mismatch -> unbound with sigValid: true", async () => {
    const ecIssuer = await generateEs384Issuer("lab.smarthealth.cards");
    const previewBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([1, 2, 3]) });
    const otherPreviewBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([4, 5, 6]) });
    const fullCard = { codec: { id: 1 }, input: new Uint8Array([0xaa, 0xbb, 0xcc]) };

    const boundSigned = await signCardInline({
      card: fullCard,
      algId: AUTH_ALG.ES384,
      privateKey: ecIssuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: ecIssuer.iss, kidPrefix: await kidPrefix8(ecIssuer.kid) },
      previewInnerBody: previewBody,
    });

    const okBound = await verifyCardInline(boundSigned, {
      jwks: ecIssuer.jwks,
      previewInnerBody: previewBody,
    });
    expect(okBound.valid).toBe(true);
    expect(okBound.status).toBe("ok");
    expect(okBound.sigValid).toBe(true);
    expect(okBound.previewBound).toBe(true);
    expect(okBound.algName).toBe("ES384");
    expect(okBound.postQuantum).toBe(false);

    const mismatch = await verifyCardInline(boundSigned, {
      jwks: ecIssuer.jwks,
      previewInnerBody: otherPreviewBody,
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.status).toBe("unbound");
    expect(mismatch.sigValid).toBe(true);
    expect(mismatch.previewBound).toBe(false);
    expect(mismatch.algName).toBe("ES384");
    expect(mismatch.postQuantum).toBe(false);
  });

  test("ES384 tampered signature, tampered body, wrong sig length, and bad publicKeyBytes -> bad-sig", async () => {
    const ecIssuer = await generateEs384Issuer("clinic.example.org");
    const card = { codec: { id: 1 }, input: new Uint8Array([1, 2, 3, 4]) };
    const keyRef = { kind: "iss-kid" as const, iss: ecIssuer.iss, kidPrefix: await kidPrefix8(ecIssuer.kid) };

    const signed = await signCardInline({
      card,
      algId: AUTH_ALG.ES384,
      privateKey: ecIssuer.kp.privateKey,
      keyRef,
    });
    const parsed = parseEnvelope(signed);
    if (parsed.auth.kind !== "inline-sig") throw new Error("unreachable");

    // 1. Tampered signature byte
    const badSig = parsed.auth.sig.slice();
    badSig[0] ^= 0x01;
    const tamperedSigCard = packAuthInline({
      algId: AUTH_ALG.ES384,
      keyRef,
      sig: badSig,
      inner: parsed.inner.rawBody,
    });
    const resBadSig = await verifyCardInline(tamperedSigCard, { jwks: ecIssuer.jwks });
    expect(resBadSig.valid).toBe(false);
    expect(resBadSig.status).toBe("bad-sig");
    expect(resBadSig.sigValid).toBe(false);
    expect(resBadSig.algName).toBe("ES384");
    expect(resBadSig.postQuantum).toBe(false);

    // 2. Tampered body byte
    const badBody = parsed.inner.rawBody.slice();
    badBody[badBody.length - 1] ^= 0xff;
    const tamperedBodyCard = packAuthInline({
      algId: AUTH_ALG.ES384,
      keyRef,
      sig: parsed.auth.sig,
      inner: badBody,
    });
    const resBadBody = await verifyCardInline(tamperedBodyCard, { jwks: ecIssuer.jwks });
    expect(resBadBody.valid).toBe(false);
    expect(resBadBody.status).toBe("bad-sig");
    expect(resBadBody.sigValid).toBe(false);

    // 3. Wrong signature length (e.g. 64 B or 95 B or 97 B)
    for (const wrongLen of [64, 95, 97]) {
      const wrongLenCard = packAuthInline({
        algId: AUTH_ALG.ES384,
        keyRef,
        sig: new Uint8Array(wrongLen).fill(0x42),
        inner: parsed.inner.rawBody,
      });
      const resWrongLen = await verifyCardInline(wrongLenCard, { jwks: ecIssuer.jwks });
      expect(resWrongLen.valid).toBe(false);
      expect(resWrongLen.status).toBe("bad-sig");
      expect(resWrongLen.sigValid).toBe(false);
    }

    // 4. Malformed publicKeyBytes (wrong prefix / wrong length) returns false, never throws
    const badPrefixPk = ecIssuer.pubBytes.slice();
    badPrefixPk[0] = 0x02;
    expect(await verifyEs384(badPrefixPk, parsed.auth.sigInput, parsed.auth.sig)).toBe(false);
    expect(await verifyEs384(new Uint8Array(65), parsed.auth.sigInput, parsed.auth.sig)).toBe(false);
  });

  test("allowedAlgs reader policy: PQ-only [AUTH_ALG.ML_DSA_65] rejects valid ES384 with status: unsupported-alg", async () => {
    const pqIssuer = await generateIssuer("clinic.example.org");
    const ecIssuer = await generateEs384Issuer("clinic.example.org");
    const mixedJwks: Jwks = { keys: [pqIssuer.jwk, ecIssuer.jwk] };
    const card = { codec: { id: 1 }, input: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) };

    const es384Card = await signCardInline({
      card,
      algId: AUTH_ALG.ES384,
      privateKey: ecIssuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: ecIssuer.iss, kidPrefix: await kidPrefix8(ecIssuer.kid) },
    });
    const pqCard = await signCardInline({
      card,
      algId: AUTH_ALG.ML_DSA_65,
      privateKey: pqIssuer.kp.privateKey,
      keyRef: { kind: "iss-kid", iss: pqIssuer.iss, kidPrefix: await kidPrefix8(pqIssuer.kid) },
    });

    // Strict PQ-only reader rejects ES384 with unsupported-alg (before any JWKS lookup)
    const rejected = await verifyCardInline(es384Card, {
      jwks: mixedJwks,
      allowedAlgs: [AUTH_ALG.ML_DSA_65],
    });
    expect(rejected.valid).toBe(false);
    expect(rejected.status).toBe("unsupported-alg");
    expect(rejected.sigValid).toBe(false);
    expect(rejected.algId).toBe(AUTH_ALG.ES384);
    expect(rejected.algName).toBe("ES384");
    expect(rejected.postQuantum).toBe(false);

    // Same PQ-only reader still accepts ML-DSA-65
    const accepted = await verifyCardInline(pqCard, {
      jwks: mixedJwks,
      allowedAlgs: [AUTH_ALG.ML_DSA_65],
    });
    expect(accepted.valid).toBe(true);
    expect(accepted.status).toBe("ok");
    expect(accepted.postQuantum).toBe(true);

    // Hash-listed buckets remain strictly ML-DSA-65 only (reject ES384 bucket JWS)
    const enc = new TextEncoder();
    const h = b64uEncode(enc.encode(JSON.stringify({ alg: "ES384", typ: HASH_BUCKET_JWS_TYP, kid: ecIssuer.kid })));
    const p = b64uEncode(
      enc.encode(JSON.stringify({ iss: `https://${ecIssuer.iss}`, prefix: "0000", iat: 1_700_000_000, hashes: ["0".repeat(64)] })),
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-384" }, ecIssuer.kp.privateKey, enc.encode(`${h}.${p}`)),
    );
    const es384BucketRes = await verifyHashBucket(`${h}.${p}.${b64uEncode(sig)}`, mixedJwks, "0".repeat(64));
    expect(es384BucketRes.valid).toBe(false);
    expect(es384BucketRes.status).toBe("unsupported-alg");
    expect(es384BucketRes.reason).toMatch(/unsupported bucket JWS alg/);
  });
});

describe("Security hardening & cryptographic agility (HTTPS-only iss, kidPrefix8, multi-candidate JWKS, bucket alg agility)", () => {
  test("rejects http:// MITM downgrade in normalizeIssUrl, parseEnvelope, and verifyHashBucket", async () => {
    expect(normalizeIssUrl("issuer.example.org")).toBe("https://issuer.example.org");
    expect(normalizeIssUrl("https://issuer.example.org/shc2/")).toBe("https://issuer.example.org/shc2");
    expect(() => normalizeIssUrl("http://issuer.example.org")).toThrow();
    expect(() => normalizeIssUrl("/relative/path")).toThrow();
    expect(() => normalizeIssUrl("attacker@issuer.example.org")).toThrow();

    // Wire-level http:// in hash-listed card is rejected by parseEnvelope
    const innerBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([1, 2, 3]) });
    const badIssBytes = new TextEncoder().encode("http://issuer.example.org");
    const salt = new Uint8Array(16).fill(0x44);
    const body = new Uint8Array(4 + badIssBytes.length + 16 + innerBody.length);
    body[0] = 0x80;
    body[1] = 0x00;
    body[2] = 0x01;
    body[3] = badIssBytes.length;
    body.set(badIssBytes, 4);
    body.set(salt, 4 + badIssBytes.length);
    body.set(innerBody, 4 + badIssBytes.length + 16);
    const { sha256Sync } = await import("./sha256.ts");
    const wire = new Uint8Array([...body, ...sha256Sync(body).subarray(0, 2)]);
    expect(() => parseEnvelope(wire)).toThrow(/scheme/);

    // Bucket JWS with payload.iss = "http://..." is rejected both with and without expectedIss
    const issuer = await generateIssuer("hospital.example.org");
    const hashHex = hex(await computeSaltedCardHash(salt, innerBody));
    const prefix = hashHex.slice(0, 4);
    const httpIssJws = await signHashBucket(
      { iss: "http://hospital.example.org", prefix, iat: 1_700_000_000, hashes: [hashHex] },
      issuer.kp.privateKey,
      issuer.kid,
    );
    const resWithExpected = await verifyHashBucket(httpIssJws, issuer.jwks, hashHex, {
      expectedIss: "hospital.example.org",
    });
    expect(resWithExpected.valid).toBe(false);
    expect(resWithExpected.status).toBe("bad-list-sig");
    expect(resWithExpected.reason).toMatch(/HTTPS issuer/);

    const resWithoutExpected = await verifyHashBucket(httpIssJws, issuer.jwks, hashHex);
    expect(resWithoutExpected.valid).toBe(false);
    expect(resWithoutExpected.status).toBe("bad-list-sig");
    expect(resWithoutExpected.reason).toMatch(/HTTPS issuer/);

    // Explicit baseUrl override (e.g. local dev server http://127.0.0.1:8787) still works for verifyCardOnlineHashBucket
    const card = packAuthHashCheck({ iss: issuer.iss, salt, inner: innerBody });
    const validBucketJws = await signHashBucket(
      { iss: `https://${issuer.iss}`, prefix, iat: 1_700_000_000, hashes: [hashHex] },
      issuer.kp.privateKey,
      issuer.kid,
    );
    const localFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://127.0.0.1:8787/.well-known/jwks.json") {
        return new Response(JSON.stringify(issuer.jwks), { status: 200 });
      }
      if (url === `http://127.0.0.1:8787/.well-known/shc2-hashes/${prefix}.json`) {
        return new Response(JSON.stringify({ jws: validBucketJws }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    const localRes = await verifyCardOnlineHashBucket(card, {
      prefixLen: 4,
      baseUrl: "http://127.0.0.1:8787",
      fetchFn: localFetch,
    });
    expect(localRes.valid).toBe(true);
    expect(localRes.status).toBe("ok");
  });

  test("kidPrefix8 unconditionally hashes UTF-8(kid) via SHA-256: distinguishes similar prefixes and handles 13-char kids", async () => {
    const p2026 = await kidPrefix8("hospital-prod-2026");
    const p2027 = await kidPrefix8("hospital-prod-2027");
    expect(p2026.length).toBe(8);
    expect(p2027.length).toBe(8);
    expect(hex(p2026)).not.toBe(hex(p2027));

    // 13-char kid (13 % 4 === 1) previously crashed b64uDecode; now hashes cleanly
    const p13 = await kidPrefix8("key-2026-0001");
    expect(p13.length).toBe(8);
    const expected13 = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("key-2026-0001")),
    ).slice(0, 8);
    expect(p13).toEqual(expected13);

    // Base64url thumbprint kid also uses SHA-256(UTF-8(kid))[0..8] unconditionally
    const thumbKid = "u3q7YJubKG_sKHB9sIxERd5se5A5hlPHLT00yYhG_4U";
    const expectedThumb = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(thumbKid)),
    ).slice(0, 8);
    expect(await kidPrefix8(thumbKid)).toEqual(expectedThumb);
  });

  test("multi-candidate key lookup resolves colliding kidPrefix8 and filters use/key_ops", async () => {
    const issuer1 = await generateIssuer("clinic.example.org");
    const issuer2 = await generateIssuer("clinic.example.org");
    const ec1 = await generateEs384Issuer("clinic.example.org");
    const ec2 = await generateEs384Issuer("clinic.example.org");
    const card = { codec: { id: 1 }, input: new Uint8Array([5, 6, 7, 8]) };

    // Two ML-DSA-65 JWKs share the exact same kid (simulating kidPrefix8 collision); second key signs
    const sharedKid = "shared-kid-2026";
    const jwk1: AkpJwk = { ...issuer1.jwk, kid: sharedKid };
    const jwk2: AkpJwk = { ...issuer2.jwk, kid: sharedKid };
    const badPubJwk: AkpJwk = { kty: "AKP", alg: "ML-DSA-65", pub: "not-valid-length", use: "sig", kid: sharedKid };
    const collidingJwks: Jwks = { keys: [badPubJwk, jwk1, jwk2] };

    const keyRef = { kind: "iss-kid" as const, iss: "clinic.example.org", kidPrefix: await kidPrefix8(sharedKid) };
    const found = await findJwksForKeyRef(collidingJwks, keyRef, AUTH_ALG.ML_DSA_65);
    expect(found.length).toBe(3);
    expect(MAX_KEY_CANDIDATES).toBe(4);

    const signedBy2 = await signCardInline({
      card,
      privateKey: issuer2.kp.privateKey,
      keyRef,
    });
    const okRes = await verifyCardInline(signedBy2, { jwks: collidingJwks, wasmBytes, forceWasm: true });
    expect(okRes.valid).toBe(true);
    expect(okRes.status).toBe("ok");
    expect(okRes.kid).toBe(sharedKid);

    // Same collision test for ES384
    const ecSharedKid = "ec-shared-kid";
    const ecKeyRef = { kind: "iss-kid" as const, iss: "clinic.example.org", kidPrefix: await kidPrefix8(ecSharedKid) };
    const ecCollidingJwks: Jwks = {
      keys: [
        { ...ec1.jwk, kid: ecSharedKid },
        { ...ec2.jwk, kid: ecSharedKid },
      ],
    };
    const esSignedBy2 = await signCardInline({
      card,
      algId: AUTH_ALG.ES384,
      privateKey: ec2.kp.privateKey,
      keyRef: ecKeyRef,
    });
    const esOk = await verifyCardInline(esSignedBy2, { jwks: ecCollidingJwks });
    expect(esOk.valid).toBe(true);
    expect(esOk.status).toBe("ok");
    expect(esOk.kid).toBe(ecSharedKid);

    // use: "enc" and key_ops: ["encrypt"] keys MUST be ignored
    const encOnlyAkp: AkpJwk = { ...issuer2.jwk, kid: sharedKid, use: "enc" };
    const encryptOpsAkp: AkpJwk = { ...issuer2.jwk, kid: sharedKid, use: "sig", key_ops: ["encrypt"] };
    const verifyOpsAkp: AkpJwk = { ...issuer2.jwk, kid: sharedKid, use: "sig", key_ops: ["verify"] };

    expect(
      await findJwksForKeyRef({ keys: [encOnlyAkp, encryptOpsAkp] }, keyRef, AUTH_ALG.ML_DSA_65),
    ).toEqual([]);
    const encOnlyRes = await verifyCardInline(signedBy2, { jwks: { keys: [encOnlyAkp, encryptOpsAkp] } });
    expect(encOnlyRes.valid).toBe(false);
    expect(encOnlyRes.status).toBe("key-not-found");

    const verifyOpsRes = await verifyCardInline(signedBy2, { jwks: { keys: [encOnlyAkp, verifyOpsAkp] } });
    expect(verifyOpsRes.valid).toBe(true);
    expect(verifyOpsRes.status).toBe("ok");

    // Hash bucket also ignores use: "enc" / key_ops: ["encrypt"] keys
    const bucketJws = await signHashBucket(
      { iss: "https://clinic.example.org", prefix: "0000", iat: 1_700_000_000, hashes: ["0".repeat(64)] },
      issuer2.kp.privateKey,
      sharedKid,
    );
    const encBucket = await verifyHashBucket(bucketJws, { keys: [encOnlyAkp, encryptOpsAkp] }, "0".repeat(64));
    expect(encBucket.valid).toBe(false);
    expect(encBucket.status).toBe("bad-list-sig");
    expect(encBucket.reason).toMatch(/no matching ML-DSA-65 key/);
  });

  test("verifyHashBucket enforces allowedBucketAlgs (unsupported-alg) and never throws on malformed JWK pub", async () => {
    expect(DEFAULT_ALLOWED_BUCKET_ALGS).toEqual(["ML-DSA-65"]);
    expect(DEFAULT_ALLOWED_LINKED_ALGS).toEqual([AUTH_ALG.ML_DSA_65]);

    const issuer = await generateIssuer("hospital.example.org");
    const hashHex = "0".repeat(64);
    const payload = { iss: `https://${issuer.iss}`, prefix: "0000", iat: 1_700_000_000, hashes: [hashHex] };

    // Unknown future PQ alg "ML-DSA-87" with valid typ returns status: "unsupported-alg"
    const ml87Jws = await signRawJws(
      { alg: "ML-DSA-87", typ: HASH_BUCKET_JWS_TYP, kid: issuer.kid },
      payload,
      issuer.kp.privateKey,
    );
    const rMl87 = await verifyHashBucket(ml87Jws, issuer.jwks, hashHex);
    expect(rMl87.valid).toBe(false);
    expect(rMl87.status).toBe("unsupported-alg");
    expect(rMl87.kid).toBe(issuer.kid);

    // Valid ML-DSA-65 bucket disallowed by caller's allowedBucketAlgs returns status: "unsupported-alg"
    const validJws = await signHashBucket(payload, issuer.kp.privateKey, issuer.kid);
    const rDisallowed = await verifyHashBucket(validJws, issuer.jwks, hashHex, {
      allowedBucketAlgs: ["ML-DSA-87"],
    });
    expect(rDisallowed.valid).toBe(false);
    expect(rDisallowed.status).toBe("unsupported-alg");

    // Malformed JWK pub returns status: "bad-list-sig" cleanly (never throws!)
    const badJwks: Jwks = {
      keys: [{ kty: "AKP", alg: "ML-DSA-65", pub: "AAAA", use: "sig", kid: issuer.kid }],
    };
    const rBadPub = await verifyHashBucket(validJws, badJwks, hashHex);
    expect(rBadPub.valid).toBe(false);
    expect(rBadPub.status).toBe("bad-list-sig");
    expect(rBadPub.reason).toMatch(/invalid ML-DSA-65 JWK public key/);

    const badB64Jwks: Jwks = {
      keys: [{ kty: "AKP", alg: "ML-DSA-65", pub: "not+valid+b64u!", use: "sig", kid: issuer.kid }],
    };
    const rBadB64 = await verifyHashBucket(validJws, badB64Jwks, hashHex);
    expect(rBadB64.valid).toBe(false);
    expect(rBadB64.status).toBe("bad-list-sig");
    expect(rBadB64.reason).toMatch(/invalid ML-DSA-65 JWK public key/);
  });
});
