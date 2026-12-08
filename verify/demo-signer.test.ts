import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  akpPubKeyFromJwk,
  computePreviewBinding,
  computeSaltedCardHash,
  jwkThumbprint,
  keyHint8,
  kidPrefix8,
  verifyCardInline,
  verifyHashBucket,
  type AkpJwk,
  type HashBucketPayload,
  type Jwks,
} from "../src/auth.ts";
import { packInnerBody, type Card } from "../src/card.ts";
import { asBufferSource } from "../src/encoding.ts";
import { hex, sha256 } from "../src/host.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import {
  decodeMlDsa65PrivateKey,
  ML_DSA_65_DEMO_SIGNER_WASM_SHA256,
  ML_DSA_65_SEED_BYTES,
  ML_DSA_65_SIG_BYTES,
  ML_DSA_65_SK_BYTES,
  signCardInlineBrowser,
  signHashBucketBrowser,
  signMlDsa65Wasm,
  type AkpPrivateJwk,
} from "./demo-signer.ts";
import { verifyMlDsa65Wasm } from "./verifier.ts";

const signerWasmBytes = new Uint8Array(
  readFileSync(new URL("./ml-dsa-65-demo-signer.wasm", import.meta.url)),
);
const verifierWasmBytes = new Uint8Array(
  readFileSync(new URL("./ml-dsa-65.wasm", import.meta.url)),
);
const demoKeyJson = JSON.parse(
  readFileSync(new URL("../web/site/demo-key.jwk.json", import.meta.url), "utf8"),
) as {
  privateJwk: AkpPrivateJwk;
  publicJwk: AkpJwk;
};

describe("ML-DSA-65 demo signer WASM (verify/ml-dsa-65-demo-signer.wasm)", () => {
  test("passes auditWasm (mode: signer) with 0 imports, 0 floats, 0 SIMD, 0 start section, <= 256 memory pages", async () => {
    const audit = auditWasm(signerWasmBytes, { mode: "signer", maxMemoryPages: 256 });
    expect(audit.violations).toEqual([]);
    expect(audit.sections).not.toContain(2); // zero import section
    expect(audit.sections).not.toContain(8); // zero start section
    expect(audit.memoryMaxPages).toBeDefined();
    expect(audit.memoryMaxPages!).toBeLessThanOrEqual(256);

    // mode: "verifier" must reject shc_sign_seed while mode: "signer" accepts it
    const verifierAudit = auditWasm(signerWasmBytes, { mode: "verifier", maxMemoryPages: 256 });
    expect(verifierAudit.violations).toContain("unexpected export shc_sign_seed (kind 0)");

    const mod = await WebAssembly.compile(signerWasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(["memory", "shc_alloc", "shc_sign_seed"]);

    expect(hex(await sha256(signerWasmBytes))).toBe(ML_DSA_65_DEMO_SIGNER_WASM_SHA256);
  });

  test("enforces ML_DSA_65_DEMO_SIGNER_WASM_SHA256 pin and rejects tampered WASM bytes", async () => {
    const privSeed = decodeMlDsa65PrivateKey(demoKeyJson.privateJwk);
    const msg = new TextEncoder().encode("tamper-pin-check");
    const tampered = signerWasmBytes.slice();
    tampered[tampered.length - 1] ^= 0x01;

    await expect(signMlDsa65Wasm(tampered, privSeed, msg)).rejects.toThrow(/SHA-256 mismatch/);

    // Explicit wrong expectedSha256 also rejects genuine bytes
    await expect(
      signMlDsa65Wasm(signerWasmBytes, privSeed, msg, undefined, {
        expectedSha256: "0".repeat(64),
      }),
    ).rejects.toThrow(/SHA-256 mismatch/);

    // skipPinCheck allows bypassing pin check in tests
    const sig = await signMlDsa65Wasm(signerWasmBytes, privSeed, msg, undefined, {
      expectedSha256: "0".repeat(64),
      skipPinCheck: true,
    });
    expect(sig.length).toBe(ML_DSA_65_SIG_BYTES);
  });

  test("signs with site/demo-key.jwk.json and cross-verifies with Bun WebCrypto + verify/ml-dsa-65.wasm", async () => {
    const privSeed = decodeMlDsa65PrivateKey(demoKeyJson.privateJwk);
    expect(privSeed.length).toBe(ML_DSA_65_SEED_BYTES);

    const pubBytes = akpPubKeyFromJwk(demoKeyJson.publicJwk);
    const webCryptoPubKey = await crypto.subtle.importKey(
      "jwk",
      demoKeyJson.publicJwk as JsonWebKey,
      { name: "ML-DSA-65" },
      false,
      ["verify"],
    );

    const messages = [
      new Uint8Array(0),
      new TextEncoder().encode("SHC2 client-side ML-DSA-65 demo signer interop"),
      new Uint8Array(4096).map((_, i) => (i * 73 + 19) & 0xff),
    ];

    for (const msg of messages) {
      const sig = await signMlDsa65Wasm(signerWasmBytes, privSeed, msg);
      expect(sig.length).toBe(ML_DSA_65_SIG_BYTES);

      // 1. Bun native WebCrypto verify
      const nativeOk = await crypto.subtle.verify(
        { name: "ML-DSA-65" },
        webCryptoPubKey,
        asBufferSource(sig),
        asBufferSource(msg),
      );
      expect(nativeOk).toBe(true);

      // 2. Policy-pinned verify/ml-dsa-65.wasm verify
      const wasmOk = await verifyMlDsa65Wasm(pubBytes, msg, sig, verifierWasmBytes);
      expect(wasmOk).toBe(true);

      // Tampered signature must fail both verifiers
      const badSig = sig.slice();
      badSig[badSig.length >> 1] ^= 0x40;
      expect(await crypto.subtle.verify({ name: "ML-DSA-65" }, webCryptoPubKey, badSig, asBufferSource(msg))).toBe(
        false,
      );
      expect(await verifyMlDsa65Wasm(pubBytes, msg, badSig, verifierWasmBytes)).toBe(false);

      // Tampered message must fail both verifiers
      if (msg.length > 0) {
        const badMsg = msg.slice();
        badMsg[0] ^= 0x01;
        expect(
          await crypto.subtle.verify({ name: "ML-DSA-65" }, webCryptoPubKey, asBufferSource(sig), badMsg),
        ).toBe(false);
        expect(await verifyMlDsa65Wasm(pubBytes, badMsg, sig, verifierWasmBytes)).toBe(false);
      }
    }

    // Deterministic signing with explicit rnd32 produces identical signatures
    const msg = new TextEncoder().encode("deterministic-check");
    const fixedRnd = new Uint8Array(32).fill(0x5a);
    const sigA = await signMlDsa65Wasm(signerWasmBytes, privSeed, msg, fixedRnd);
    const sigB = await signMlDsa65Wasm(signerWasmBytes, privSeed, msg, fixedRnd);
    expect(sigA).toEqual(sigB);
    expect(await verifyMlDsa65Wasm(pubBytes, msg, sigA, verifierWasmBytes)).toBe(true);
  });

  test("Signed card: signCardInlineBrowser -> verifyCardInline (WebCrypto + pinned WASM)", async () => {
    const kid = await jwkThumbprint(demoKeyJson.publicJwk);
    const pubBytes = akpPubKeyFromJwk(demoKeyJson.publicJwk);
    const jwks: Jwks = {
      keys: [{ ...demoKeyJson.publicJwk, use: "sig", kid }],
    };

    const card: Card = {
      codec: { id: 1 },
      input: new TextEncoder().encode("demo-inline-payload-v0.2"),
    };

    // Case 1: iss-kid KeyRef
    const issKidCard = await signCardInlineBrowser({
      card,
      privateKey: demoKeyJson.privateJwk,
      keyRef: {
        kind: "iss-kid",
        iss: "demo.shc2.example",
        kidPrefix: await kidPrefix8(kid),
      },
      wasmBytes: signerWasmBytes,
    });

    const resNative = await verifyCardInline(issKidCard, { jwks, forceWasm: false });
    expect(resNative.valid).toBe(true);
    expect(resNative.status).toBe("ok");
    expect(resNative.sigValid).toBe(true);
    expect(resNative.bindsSha256Hex).toBeUndefined();
    expect(resNative.previewBound).toBeUndefined();
    expect(resNative.iss).toBe("demo.shc2.example");
    expect(resNative.kid).toBe(kid);
    expect(resNative.inner.input).toEqual(card.input);

    const resWasm = await verifyCardInline(issKidCard, {
      jwks,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(resWasm.valid).toBe(true);
    expect(resWasm.status).toBe("ok");
    expect(resWasm.sigValid).toBe(true);
    expect(resWasm.kid).toBe(kid);

    // Case 2: key-hint KeyRef (standalone)
    const keyHintCard = await signCardInlineBrowser({
      card,
      privateKey: decodeMlDsa65PrivateKey(demoKeyJson.privateJwk),
      keyRef: {
        kind: "key-hint",
        hint: await keyHint8(pubBytes),
      },
      wasmBytes: signerWasmBytes,
    });

    const hintWasm = await verifyCardInline(keyHintCard, {
      jwks,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(hintWasm.valid).toBe(true);
    expect(hintWasm.status).toBe("ok");
    expect(hintWasm.sigValid).toBe(true);
    expect(hintWasm.kid).toBe(kid);

    // Case 3: card-bound signed card (bind_kind = 0x01 || 32 B) via bindsSha256 & previewInnerBody
    const previewBody = packInnerBody({
      codec: { id: 1 },
      input: new TextEncoder().encode("offline-qr-preview"),
    });
    const previewDigest = await computePreviewBinding(previewBody);
    const boundCard = await signCardInlineBrowser({
      card,
      privateKey: demoKeyJson.privateJwk,
      keyRef: {
        kind: "iss-kid",
        iss: "demo.shc2.example",
        kidPrefix: await kidPrefix8(kid),
      },
      bindsSha256: previewDigest,
      wasmBytes: signerWasmBytes,
    });

    const boundNative = await verifyCardInline(boundCard, {
      jwks,
      previewInnerBody: previewBody,
      forceWasm: false,
    });
    expect(boundNative.valid).toBe(true);
    expect(boundNative.status).toBe("ok");
    expect(boundNative.sigValid).toBe(true);
    expect(boundNative.previewBound).toBe(true);
    expect(boundNative.bindsSha256Hex).toBe(hex(previewDigest));

    const boundWasm = await verifyCardInline(boundCard, {
      jwks,
      expectedBindsSha256: previewDigest,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(boundWasm.valid).toBe(true);
    expect(boundWasm.status).toBe("ok");
    expect(boundWasm.sigValid).toBe(true);
    expect(boundWasm.previewBound).toBe(true);

    // Wrong card fails binding check while keeping sigValid: true (status: "unbound")
    const wrongPreviewBody = packInnerBody({
      codec: { id: 1 },
      input: new TextEncoder().encode("different-qr-preview"),
    });
    const wrongPreviewRes = await verifyCardInline(boundCard, {
      jwks,
      previewInnerBody: wrongPreviewBody,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(wrongPreviewRes.valid).toBe(false);
    expect(wrongPreviewRes.status).toBe("unbound");
    expect(wrongPreviewRes.sigValid).toBe(true);
    expect(wrongPreviewRes.previewBound).toBe(false);
    expect(wrongPreviewRes.error).toMatch(/not bound to this QR preview/);

    // Deterministic signing with previewInnerBody matches bindsSha256 byte-for-byte
    const fixedRnd = new Uint8Array(32).fill(0x3c);
    const detA = await signCardInlineBrowser({
      card,
      privateKey: demoKeyJson.privateJwk,
      keyRef: { kind: "key-hint", hint: await keyHint8(pubBytes) },
      bindsSha256: previewDigest,
      wasmBytes: signerWasmBytes,
      rnd32: fixedRnd,
    });
    const detB = await signCardInlineBrowser({
      card,
      privateKey: demoKeyJson.privateJwk,
      keyRef: { kind: "key-hint", hint: await keyHint8(pubBytes) },
      previewInnerBody: previewBody,
      wasmBytes: signerWasmBytes,
      rnd32: fixedRnd,
    });
    expect(detA).toEqual(detB);

    // Tampering with signed inner payload fails verifyCardInline (sigValid: false, status: "bad-sig")
    const tampered = issKidCard.slice();
    // Flip a byte inside the signature region
    tampered[40] ^= 0x01;
    // Update the trailing 2-byte envelope check so it reaches ML-DSA-65 verification
    const check = await sha256(tampered.subarray(0, tampered.length - 2));
    tampered[tampered.length - 2] = check[0]!;
    tampered[tampered.length - 1] = check[1]!;
    const badRes = await verifyCardInline(tampered, {
      jwks,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(badRes.valid).toBe(false);
    expect(badRes.status).toBe("bad-sig");
    expect(badRes.sigValid).toBe(false);
  });

  test("Hash-listed card: signHashBucketBrowser -> verifyHashBucket (WebCrypto + pinned WASM)", async () => {
    const kid = await jwkThumbprint(demoKeyJson.publicJwk);
    const jwks: Jwks = {
      keys: [{ ...demoKeyJson.publicJwk, use: "sig", kid }],
    };

    const innerRawBody = packInnerBody({
      codec: { id: 2 },
      input: new TextEncoder().encode("demo-hash-listed-card"),
    });
    const salt = new Uint8Array(16).map((_, i) => i + 1);
    const hashHex = hex(await computeSaltedCardHash(salt, innerRawBody));
    const prefix = hashHex.slice(0, 4);

    const bucket: HashBucketPayload = {
      iss: "https://demo.shc2.example",
      prefix,
      iat: 1_750_000_000,
      exp: 1_900_000_000,
      hashes: [hashHex],
    };

    // Options-object call form
    const jwsOpts = await signHashBucketBrowser({
      bucket,
      privateKey: demoKeyJson.privateJwk,
      kid,
      wasmBytes: signerWasmBytes,
    });

    const nativeOk = await verifyHashBucket(jwsOpts, jwks, hashHex, {
      now: 1_750_000_100,
      forceWasm: false,
    });
    expect(nativeOk.valid).toBe(true);
    expect(nativeOk.status).toBe("ok");
    expect(nativeOk.iss).toBe(bucket.iss);
    expect(nativeOk.kid).toBe(kid);
    expect(nativeOk.prefix).toBe(prefix);

    const wasmOk = await verifyHashBucket(jwsOpts, jwks, hashHex, {
      now: 1_750_000_100,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(wasmOk.valid).toBe(true);
    expect(wasmOk.status).toBe("ok");

    // Positional call form
    const jwsPos = await signHashBucketBrowser(
      bucket,
      decodeMlDsa65PrivateKey(demoKeyJson.privateJwk),
      kid,
      signerWasmBytes,
    );
    const posOk = await verifyHashBucket(JSON.stringify({ jws: jwsPos }), jwks, hashHex, {
      now: 1_750_000_100,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(posOk.valid).toBe(true);
    expect(posOk.status).toBe("ok");

    // Non-member hash fails with status: "not-listed"
    const otherHash = `${prefix}${"0".repeat(60)}`;
    const missRes = await verifyHashBucket(jwsOpts, jwks, otherHash, {
      now: 1_750_000_100,
      wasmBytes: verifierWasmBytes,
      forceWasm: true,
    });
    expect(missRes.valid).toBe(false);
    expect(missRes.status).toBe("not-listed");
  });

  test("rejects malformed keys and rnd32 cleanly", async () => {
    const msg = new TextEncoder().encode("error-path");
    await expect(
      signMlDsa65Wasm(signerWasmBytes, new Uint8Array(16), msg),
    ).rejects.toThrow(/32 or 4032/);

    const privSeed = decodeMlDsa65PrivateKey(demoKeyJson.privateJwk);
    await expect(
      signMlDsa65Wasm(signerWasmBytes, privSeed, msg, new Uint8Array(16)),
    ).rejects.toThrow(/32 bytes/);

    // Malformed 4,032-byte expanded sk (all 0xff fails FIPS 204 s1/s2 coefficient bounds)
    await expect(
      signMlDsa65Wasm(signerWasmBytes, new Uint8Array(ML_DSA_65_SK_BYTES).fill(0xff), msg),
    ).rejects.toThrow(/malformed ml-dsa-65 private key/);
  });
});
