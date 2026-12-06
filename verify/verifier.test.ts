import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AUTH_ALG, ES384_PK_BYTES, ES384_SIG_BYTES } from "../src/card.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import {
  getVerifierDescriptor,
  ML_DSA_65_PK_BYTES,
  ML_DSA_65_SIG_BYTES,
  ML_DSA_65_WASM_SHA256,
  VERIFIER_MAX_MEMORY_PAGES,
  VERIFIER_REGISTRY,
  VERIFY_STATUS,
  verifyMlDsa65Native,
  verifyMlDsa65WasmStatus,
} from "./verifier.ts";

const wasmBytes = new Uint8Array(readFileSync(new URL("./ml-dsa-65.wasm", import.meta.url)));

describe("VERIFIER_REGISTRY & VERIFY-ABI hardening", () => {
  test("VERIFIER_REGISTRY and getVerifierDescriptor describe ML-DSA-65 and ES384 accurately", () => {
    expect(VERIFIER_REGISTRY.size).toBe(2);

    const mlDsa = getVerifierDescriptor(AUTH_ALG.ML_DSA_65);
    expect(mlDsa).toEqual({
      algId: AUTH_ALG.ML_DSA_65,
      name: "ML-DSA-65",
      postQuantum: true,
      pkBytes: ML_DSA_65_PK_BYTES,
      sigBytes: ML_DSA_65_SIG_BYTES,
      wasmSha256: ML_DSA_65_WASM_SHA256,
      wasmPath: "verify/ml-dsa-65.wasm",
    });

    const es384 = getVerifierDescriptor(AUTH_ALG.ES384);
    expect(es384).toEqual({
      algId: AUTH_ALG.ES384,
      name: "ES384",
      postQuantum: false,
      pkBytes: ES384_PK_BYTES,
      sigBytes: ES384_SIG_BYTES,
    });

    expect(getVerifierDescriptor(AUTH_ALG.ES256)).toBeUndefined();
    expect(getVerifierDescriptor(99)).toBeUndefined();
  });

  test("maxMemoryPages = 256 (16 MiB) passes audit on real verify/ml-dsa-65.wasm and verifies signatures", async () => {
    expect(VERIFIER_MAX_MEMORY_PAGES).toBe(256);
    const audit = auditWasm(wasmBytes, { mode: "verifier", maxMemoryPages: VERIFIER_MAX_MEMORY_PAGES });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeLessThanOrEqual(256);

    const kp = (await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pk = new Uint8Array(await crypto.subtle.exportKey("raw-public" as "raw", kp.publicKey));
    const msg = new TextEncoder().encode("verifier-256-pages-test");
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, kp.privateKey, msg));

    expect(await verifyMlDsa65WasmStatus(pk, msg, sig, wasmBytes)).toBe(VERIFY_STATUS.VALID);
  });

  test("verifyMlDsa65Native handles malformed keys/sigs without throwing and distinguishes DataError vs NotSupportedError", async () => {
    const msg = new TextEncoder().encode("malformed-key-test");

    // Wrong key/sig lengths immediately return false
    expect(await verifyMlDsa65Native(new Uint8Array(100), msg, new Uint8Array(ML_DSA_65_SIG_BYTES))).toBe(false);
    expect(await verifyMlDsa65Native(new Uint8Array(ML_DSA_65_PK_BYTES), msg, new Uint8Array(100))).toBe(false);

    // Correct-length garbage bytes return false (never throw)
    const garbagePk = new Uint8Array(ML_DSA_65_PK_BYTES).fill(0xff);
    const garbageSig = new Uint8Array(ML_DSA_65_SIG_BYTES).fill(0xff);
    expect(await verifyMlDsa65Native(garbagePk, msg, garbageSig)).toBe(false);

    // Simulated DataError from WebCrypto importKey returns false (runtime supports ML-DSA-65, key is malformed)
    const origImportKey = crypto.subtle.importKey.bind(crypto.subtle);
    try {
      (crypto.subtle as any).importKey = async () => {
        throw new DOMException("Invalid keyData", "DataError");
      };
      expect(await verifyMlDsa65Native(garbagePk, msg, garbageSig)).toBe(false);

      // Simulated NotSupportedError from WebCrypto importKey returns null (fallback to WASM)
      (crypto.subtle as any).importKey = async () => {
        throw new DOMException("Unrecognized algorithm name", "NotSupportedError");
      };
      expect(await verifyMlDsa65Native(garbagePk, msg, garbageSig)).toBeNull();
    } finally {
      (crypto.subtle as any).importKey = origImportKey;
    }
  });

  test("all committed WASM binaries (verify/*.wasm + codecs/*/*.wasm) contain zero host path leaks (/home/ or /Users/)", () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const wasmPaths: string[] = [];

    const verifyDir = join(repoRoot, "verify");
    for (const name of readdirSync(verifyDir)) {
      if (name.endsWith(".wasm")) wasmPaths.push(join(verifyDir, name));
    }

    const codecsDir = join(repoRoot, "codecs");
    for (const codec of readdirSync(codecsDir, { withFileTypes: true })) {
      if (!codec.isDirectory()) continue;
      const dir = join(codecsDir, codec.name);
      for (const name of readdirSync(dir)) {
        if (name.endsWith(".wasm")) wasmPaths.push(join(dir, name));
      }
    }

    expect(wasmPaths.length).toBeGreaterThanOrEqual(17);

    const leaked: string[] = [];
    for (const p of wasmPaths) {
      const buf = readFileSync(p);
      if (buf.includes("/home/") || buf.includes("/Users/")) {
        leaked.push(p);
      }
    }
    expect(leaked).toEqual([]);
  });
});
