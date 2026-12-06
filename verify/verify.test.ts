import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { hex, sha256 } from "../src/host.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import {
  ML_DSA_65_PK_BYTES,
  ML_DSA_65_SIG_BYTES,
  ML_DSA_65_WASM_SHA256,
  VERIFY_STATUS,
  verifyMlDsa65,
  verifyMlDsa65Native,
  verifyMlDsa65Wasm,
  verifyMlDsa65WasmStatus,
} from "./verifier.ts";

const wasmPath = new URL("./ml-dsa-65.wasm", import.meta.url);
const wasmBytes = new Uint8Array(readFileSync(wasmPath));

describe("VERIFY-ABI v0.1 ml-dsa-65.wasm", () => {
  test("passes static audit with zero imports, zero floats, zero start section", () => {
    const auditAny = auditWasm(wasmBytes);
    expect(auditAny.violations).toEqual([]);
    expect(auditAny.sections).not.toContain(2); // no import section
    expect(auditAny.sections).not.toContain(8); // no start section

    const auditStrict = auditWasm(wasmBytes, { mode: "verifier", maxMemoryPages: 1024 });
    expect(auditStrict.violations).toEqual([]);
    expect(auditStrict.memoryMaxPages).toBeLessThanOrEqual(1024);
  });

  test("matches pinned SHA-256 digest", async () => {
    const actual = hex(await sha256(wasmBytes));
    expect(actual).toBe(ML_DSA_65_WASM_SHA256);
  });

  test("rejects tampered WASM bytes on SHA-256 pin check", async () => {
    const tampered = wasmBytes.slice();
    tampered[tampered.length - 1] ^= 0x01;
    const pk = new Uint8Array(ML_DSA_65_PK_BYTES);
    const sig = new Uint8Array(ML_DSA_65_SIG_BYTES);
    await expect(verifyMlDsa65Wasm(pk, new Uint8Array(), sig, tampered)).rejects.toThrow(/SHA-256 mismatch/);
  });

  test("cross-engine interop: Bun native ML-DSA-65 sign -> both WebCrypto and WASM verify", async () => {
    const kp1 = (await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const kp2 = (await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pk1 = new Uint8Array(await crypto.subtle.exportKey("raw-public" as "raw", kp1.publicKey));
    const pk2 = new Uint8Array(await crypto.subtle.exportKey("raw-public" as "raw", kp2.publicKey));
    expect(pk1.length).toBe(ML_DSA_65_PK_BYTES);

    const messages = [
      new Uint8Array(0),
      new TextEncoder().encode("SHC2 dense QR post-quantum verification"),
      new Uint8Array(4096).map((_, i) => (i * 31 + 7) & 0xff),
    ];

    for (const msg of messages) {
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, kp1.privateKey, msg));
      expect(sig.length).toBe(ML_DSA_65_SIG_BYTES);

      // Valid signature matches on both engines
      expect(await verifyMlDsa65Native(pk1, msg, sig)).toBe(true);
      expect(await verifyMlDsa65WasmStatus(pk1, msg, sig, wasmBytes)).toBe(VERIFY_STATUS.VALID);
      expect(await verifyMlDsa65(pk1, msg, sig, wasmBytes, { forceWasm: true })).toBe(true);

      // Flipped signature bits (start, middle, end) fail on both engines
      for (const pos of [0, 1000, sig.length - 1]) {
        const badSig = sig.slice();
        badSig[pos] ^= 0x80;
        expect(await verifyMlDsa65Native(pk1, msg, badSig)).toBe(false);
        expect(await verifyMlDsa65WasmStatus(pk1, msg, badSig, wasmBytes)).toBe(VERIFY_STATUS.INVALID);
      }

      // Flipped message bit fails on both engines
      if (msg.length > 0) {
        const badMsg = msg.slice();
        badMsg[msg.length >> 1] ^= 0x01;
        expect(await verifyMlDsa65Native(pk1, badMsg, sig)).toBe(false);
        expect(await verifyMlDsa65WasmStatus(pk1, badMsg, sig, wasmBytes)).toBe(VERIFY_STATUS.INVALID);
      }

      // Wrong public key fails on both engines
      expect(await verifyMlDsa65Native(pk2, msg, sig)).toBe(false);
      expect(await verifyMlDsa65WasmStatus(pk2, msg, sig, wasmBytes)).toBe(VERIFY_STATUS.INVALID);
    }

    // Malformed lengths return STATUS_MALFORMED (2)
    const validSig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, kp1.privateKey, messages[1]!));
    expect(await verifyMlDsa65WasmStatus(pk1.subarray(0, 100), messages[1]!, validSig, wasmBytes)).toBe(
      VERIFY_STATUS.MALFORMED,
    );
    expect(await verifyMlDsa65WasmStatus(pk1, messages[1]!, validSig.subarray(0, 100), wasmBytes)).toBe(
      VERIFY_STATUS.MALFORMED,
    );
  });
});
