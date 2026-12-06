import { describe, expect, test } from "bun:test";
import {
  AUTH_ALG,
  authAlgName,
  BIND_NONE,
  BIND_TO_CARD,
  buildHashDigestInput,
  buildInlineSigInput,
  CHECK_BYTES,
  encodeBindBytes,
  encodeKeyRef,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SENTINEL_0,
  ENVELOPE_SENTINEL_1,
  ENVELOPE_SIGNED,
  ES384_PK_BYTES,
  ES384_SIG_BYTES,
  isPostQuantumAlg,
  isReservedHashCodecId,
  pack,
  packAuthHashCheck,
  packAuthInline,
  packAuthSigned,
  packInnerBody,
  parse,
  parseEnvelope,
  parseInnerBody,
  RESERVED_HASH_CODEC_ID_MAX,
  RESERVED_HASH_CODEC_ID_MIN,
  validateWireIss,
  type KeyRef,
} from "./card.ts";
import { validateRegistryEntry } from "./registry.ts";
import { sha256Sync } from "./sha256.ts";

describe("unsigned cards (v0.1 backward compatibility)", () => {
  test("single-byte and multi-byte LEB128 codec IDs round-trip identically", () => {
    const input = new Uint8Array([1, 2, 3, 4, 5]);
    for (const id of [1, 7, 119, 128, 300, 16383, 16384, 1_000_000]) {
      const packed = pack({ codec: { id }, input });
      expect(parse(packed)).toEqual({ codec: { id }, input });
      const env = parseEnvelope(packed);
      expect(env.auth).toEqual({ kind: "none" });
      expect(env.inner.codec).toEqual({ id });
      expect(env.inner.input).toEqual(input);
      expect(env.inner.rawBody).toEqual(packInnerBody({ codec: { id }, input }));
    }
    // Check byte 0 for id=1 is 0x01 and total overhead is 1 + CHECK_BYTES
    const c1 = pack({ codec: { id: 1 }, input });
    expect(c1[0]).toBe(1);
    expect(c1.length).toBe(1 + input.length + CHECK_BYTES);
  });

  test("SHA-256 hash-addressed codec reference (including hashes starting with 0x00 or 0x80) round-trips", () => {
    const input = new Uint8Array([9, 8, 7]);
    for (const firstByte of [0x00, 0x80, 0xff]) {
      const hash = new Uint8Array(32).fill(0xab);
      hash[0] = firstByte;
      const packed = pack({ codec: { sha256: hash }, input });
      expect(packed[0]).toBe(0x00);
      expect(parse(packed)).toEqual({ codec: { sha256: hash }, input });
      const env = parseEnvelope(packed);
      expect(env.auth).toEqual({ kind: "none" });
      expect(env.inner.codec).toEqual({ sha256: hash });
      expect(env.inner.input).toEqual(input);
    }
  });

  test("rejects non-canonical LEB128 and corrupted check bytes", () => {
    const padded = new Uint8Array([0x81, 0x00, 0x42]);
    const withCheck = new Uint8Array([...padded, ...sha256Sync(padded).subarray(0, CHECK_BYTES)]);
    expect(() => parse(withCheck)).toThrow(/shortest form/);

    const valid = pack({ codec: { id: 1 }, input: new Uint8Array([1, 2, 3]) });
    const flipped = valid.slice();
    flipped[1] ^= 0x01;
    expect(() => parse(flipped)).toThrow(/check failed/);
    expect(() => parseEnvelope(flipped)).toThrow(/check failed/);
  });
});

describe("hash-listed card wrapper (0x80 0x00 0x01)", () => {
  test("round-trips with implicit https:// and domain-separated digestInput", () => {
    const salt = new Uint8Array(16).map((_, i) => i + 1);
    const innerCard = { codec: { id: 1 }, input: new Uint8Array([10, 20, 30, 40]) };
    const rawBody = packInnerBody(innerCard);

    const packed = packAuthHashCheck({
      iss: "https://issuer.example.org/shc2/",
      salt,
      inner: innerCard,
    });

    // Starts with non-canonical LEB128 sentinel 0x80 0x00 + tag 0x01
    expect(packed[0]).toBe(ENVELOPE_SENTINEL_0);
    expect(packed[1]).toBe(ENVELOPE_SENTINEL_1);
    expect(packed[2]).toBe(ENVELOPE_HASH_LISTED);

    // Legacy v0.1 parse() refuses outer wrapper cleanly
    expect(() => parse(packed)).toThrow(/shortest form/);

    const env = parseEnvelope(packed);
    expect(env.auth.kind).toBe("hash-bucket");
    if (env.auth.kind !== "hash-bucket") throw new Error("unreachable");
    expect(env.auth.iss).toBe("issuer.example.org/shc2");
    expect(env.auth.salt).toEqual(salt);
    expect(env.inner.codec).toEqual({ id: 1 });
    expect(env.inner.input).toEqual(innerCard.input);
    expect(env.inner.rawBody).toEqual(rawBody);
    expect(env.auth.digestInput).toEqual(buildHashDigestInput(salt, rawBody));
  });

  test("2-byte check catches bit flips in issuer, salt, or inner body", () => {
    const salt = new Uint8Array(16).fill(0x55);
    const packed = packAuthHashCheck({
      iss: "clinic.example.org",
      salt,
      inner: { codec: { id: 42 }, input: new Uint8Array([1, 2, 3, 4]) },
    });
    for (const pos of [0, 2, 5, 25, packed.length - 3, packed.length - 1]) {
      const bad = packed.slice();
      bad[pos] ^= 0x04;
      expect(() => parseEnvelope(bad)).toThrow(/check failed/);
    }
  });
});

describe("signed card wrapper (0x80 0x00 0x02)", () => {
  test("encodeBindBytes encodes standalone (0x00) and card-bound (0x01 || 32 B) and validates length", () => {
    expect(encodeBindBytes(undefined)).toEqual(new Uint8Array([BIND_NONE]));
    const digest = new Uint8Array(32).map((_, i) => i);
    const encoded = encodeBindBytes(digest);
    expect(encoded.length).toBe(33);
    expect(encoded[0]).toBe(BIND_TO_CARD);
    expect(encoded.subarray(1)).toEqual(digest);

    for (const badLen of [0, 1, 16, 31, 33, 64]) {
      expect(() => encodeBindBytes(new Uint8Array(badLen))).toThrow(/32 bytes/);
    }
  });

  test("round-trips standalone (bind_kind=0x00) with iss-kid and 3309-byte ML-DSA-65 signature", () => {
    const keyRef: KeyRef = {
      kind: "iss-kid",
      iss: "https://issuer.example.org",
      kidPrefix: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    };
    const sig = new Uint8Array(3309).map((_, i) => i & 0xff);
    const hash = new Uint8Array(32).fill(0x33);
    const innerCard = { codec: { sha256: hash }, input: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) };
    const rawBody = packInnerBody(innerCard);

    const packed = packAuthInline({
      algId: AUTH_ALG.ML_DSA_65,
      keyRef,
      sig,
      inner: innerCard,
    });
    // Alias packAuthSigned produces identical bytes
    expect(packAuthSigned({ algId: AUTH_ALG.ML_DSA_65, keyRef, sig, inner: innerCard })).toEqual(packed);

    const keyRefBytes = encodeKeyRef(keyRef);
    expect(packed[0]).toBe(ENVELOPE_SENTINEL_0);
    expect(packed[1]).toBe(ENVELOPE_SENTINEL_1);
    expect(packed[2]).toBe(ENVELOPE_SIGNED);
    expect(packed[3]).toBe(AUTH_ALG.ML_DSA_65);
    expect(packed[4 + keyRefBytes.length]).toBe(BIND_NONE);

    const env = parseEnvelope(packed);
    expect(env.auth.kind).toBe("inline-sig");
    if (env.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(env.auth.algId).toBe(AUTH_ALG.ML_DSA_65);
    expect(env.auth.keyRef).toEqual({
      kind: "iss-kid",
      iss: "issuer.example.org",
      kidPrefix: keyRef.kidPrefix,
    });
    expect(env.auth.bindsSha256).toBeUndefined();
    expect(env.auth.sig).toEqual(sig);
    expect(env.inner.codec).toEqual({ sha256: hash });
    expect(env.inner.input).toEqual(innerCard.input);
    expect(env.inner.rawBody).toEqual(rawBody);
    expect(env.auth.sigInput).toEqual(buildInlineSigInput(AUTH_ALG.ML_DSA_65, keyRef, rawBody));
  });

  test("round-trips card-bound (bind_kind=0x01 || 32 B) signed card with distinct sigInput", () => {
    const keyRef: KeyRef = {
      kind: "iss-kid",
      iss: "https://lab.smarthealth.cards",
      kidPrefix: new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80]),
    };
    const previewBody = packInnerBody({ codec: { id: 1 }, input: new Uint8Array([1, 2, 3]) });
    const bindsSha256 = sha256Sync(previewBody);
    const sig = new Uint8Array(3309).map((_, i) => (i * 7) & 0xff);
    const fullCard = { codec: { id: 1 }, input: new Uint8Array([9, 8, 7, 6, 5]) };
    const fullBody = packInnerBody(fullCard);

    const packed = packAuthInline({
      algId: AUTH_ALG.ML_DSA_65,
      keyRef,
      bindsSha256,
      sig,
      inner: fullCard,
    });

    const keyRefBytes = encodeKeyRef(keyRef);
    const bindOffset = 4 + keyRefBytes.length;
    expect(packed[bindOffset]).toBe(BIND_TO_CARD);
    expect(packed.subarray(bindOffset + 1, bindOffset + 33)).toEqual(bindsSha256);

    const env = parseEnvelope(packed);
    expect(env.auth.kind).toBe("inline-sig");
    if (env.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(env.auth.bindsSha256).toEqual(bindsSha256);
    expect(env.auth.sig).toEqual(sig);
    expect(env.inner.rawBody).toEqual(fullBody);
    expect(env.auth.sigInput).toEqual(
      buildInlineSigInput(AUTH_ALG.ML_DSA_65, keyRef, fullBody, bindsSha256),
    );
    // Bound sigInput must differ from standalone sigInput (32 extra bytes)
    const standaloneSigInput = buildInlineSigInput(AUTH_ALG.ML_DSA_65, keyRef, fullBody);
    expect(env.auth.sigInput.length).toBe(standaloneSigInput.length + 32);
    expect(env.auth.sigInput).not.toEqual(standaloneSigInput);
  });

  test("round-trips with key-hint (0x01 || 8 B hint) both standalone and card-bound", () => {
    const keyRef: KeyRef = {
      kind: "key-hint",
      hint: new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x11, 0x22]),
    };
    const sig = new Uint8Array(64).fill(0x77);
    const innerCard = { codec: { id: 300 }, input: new Uint8Array([7, 8, 9]) };

    const standalone = packAuthInline({
      algId: AUTH_ALG.ES256,
      keyRef,
      sig,
      inner: innerCard,
    });
    const envStandalone = parseEnvelope(standalone);
    expect(envStandalone.auth.kind).toBe("inline-sig");
    if (envStandalone.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(envStandalone.auth.keyRef).toEqual(keyRef);
    expect(envStandalone.auth.bindsSha256).toBeUndefined();
    expect(envStandalone.inner.codec).toEqual({ id: 300 });
    expect(envStandalone.inner.input).toEqual(innerCard.input);

    const digest = new Uint8Array(32).fill(0x42);
    const bound = packAuthInline({
      algId: AUTH_ALG.ES256,
      keyRef,
      bindsSha256: digest,
      sig,
      inner: innerCard,
    });
    const envBound = parseEnvelope(bound);
    expect(envBound.auth.kind).toBe("inline-sig");
    if (envBound.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(envBound.auth.bindsSha256).toEqual(digest);
    expect(envBound.inner.input).toEqual(innerCard.input);
  });

  test("rejects reserved envelope tags, key_ref tags, bind_kind tags, and truncated bindings (D3)", () => {
    const keyRefBytes = encodeKeyRef({
      kind: "key-hint",
      hint: new Uint8Array(8).fill(0x11),
    });

    const withCheck = (body: Uint8Array) =>
      new Uint8Array([...body, ...sha256Sync(body).subarray(0, CHECK_BYTES)]);

    // Reserved envelope tags: 0x00, 0x03, 0x99, 0xff
    for (const tag of [0x00, 0x03, 0x99, 0xff]) {
      const badEnv = withCheck(new Uint8Array([ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, tag, 0x01, 0x02]));
      expect(() => parseEnvelope(badEnv)).toThrow(/unsupported auth envelope tag/);
    }

    // Reserved key_ref tags: 0x02, 0xff
    for (const krTag of [0x02, 0xff]) {
      const badKeyRef = withCheck(
        new Uint8Array([ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, AUTH_ALG.ML_DSA_65, krTag, 0x00, 0x01, 0xaa, 0x01]),
      );
      expect(() => parseEnvelope(badKeyRef)).toThrow(/key_ref tag/);
    }

    // Reserved bind_kind tags: 0x02, 0xff
    for (const bk of [0x02, 0xff]) {
      const badBindKind = withCheck(
        new Uint8Array([ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, AUTH_ALG.ML_DSA_65, ...keyRefBytes, bk, 0x01, 0xaa, 0x01]),
      );
      expect(() => parseEnvelope(badBindKind)).toThrow(new RegExp(`unsupported bind_kind 0x${bk.toString(16)}`));
    }

    // Truncated bind_kind (ends right after key_ref)
    const missingBindKind = withCheck(
      new Uint8Array([ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, AUTH_ALG.ML_DSA_65, ...keyRefBytes]),
    );
    expect(() => parseEnvelope(missingBindKind)).toThrow(/truncated bind_kind/);

    // Truncated 32-byte digest for bind_kind = 0x01 (only 16 bytes)
    const truncatedDigest = withCheck(
      new Uint8Array([
        ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, AUTH_ALG.ML_DSA_65, ...keyRefBytes, BIND_TO_CARD, ...new Uint8Array(16),
      ]),
    );
    expect(() => parseEnvelope(truncatedDigest)).toThrow(/truncated preview binding sha256/);
  });

  test("AUTH_ALG.ES384 constants, algorithm helpers, and 96-byte ES384 inline QR framing", () => {
    expect(AUTH_ALG.ES384).toBe(4);
    expect(ES384_SIG_BYTES).toBe(96);
    expect(ES384_PK_BYTES).toBe(97);

    expect(authAlgName(AUTH_ALG.ML_DSA_65)).toBe("ML-DSA-65");
    expect(authAlgName(AUTH_ALG.ES256)).toBe("ES256");
    expect(authAlgName(AUTH_ALG.ED25519)).toBe("ED25519");
    expect(authAlgName(AUTH_ALG.ES384)).toBe("ES384");
    expect(authAlgName(0)).toBe("alg-0");
    expect(authAlgName(99)).toBe("alg-99");

    expect(isPostQuantumAlg(AUTH_ALG.ML_DSA_65)).toBe(true);
    expect(isPostQuantumAlg(AUTH_ALG.ES256)).toBe(false);
    expect(isPostQuantumAlg(AUTH_ALG.ED25519)).toBe(false);
    expect(isPostQuantumAlg(AUTH_ALG.ES384)).toBe(false);
    expect(isPostQuantumAlg(99)).toBe(false);

    const keyRef: KeyRef = {
      kind: "iss-kid",
      iss: "lab.smarthealth.cards",
      kidPrefix: new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]),
    };
    const sig = new Uint8Array(ES384_SIG_BYTES).map((_, i) => (i * 3) & 0xff);
    const innerCard = { codec: { id: 1 }, input: new Uint8Array([0x11, 0x22, 0x33]) };
    const rawBody = packInnerBody(innerCard);

    const packed = packAuthInline({
      algId: AUTH_ALG.ES384,
      keyRef,
      sig,
      inner: innerCard,
    });
    // Overhead = 3 (sentinel+tag) + 1 (alg_id) + (10 + 21) (iss-kid) + 1 (bind_kind) + 1 (sig_len=96) + 96 (sig) + 2 (check) = 135 B
    expect(packed.length - rawBody.length).toBe(114 + keyRef.iss.length);
    const env = parseEnvelope(packed);
    expect(env.auth.kind).toBe("inline-sig");
    if (env.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(env.auth.algId).toBe(AUTH_ALG.ES384);
    expect(env.auth.sig).toEqual(sig);
    expect(env.auth.sigInput).toEqual(buildInlineSigInput(AUTH_ALG.ES384, keyRef, rawBody));
    expect(env.inner.rawBody).toEqual(rawBody);
  });
});

describe("cryptographic agility & wire hardening (reserved IDs, ULEB128, wire iss, registry digests)", () => {
  const withCheck = (body: Uint8Array) =>
    new Uint8Array([...body, ...sha256Sync(body).subarray(0, CHECK_BYTES)]);

  test("rejects reserved hash-addressed codec IDs 120..127 on pack & parse, while allowing 119 and 128", () => {
    expect(RESERVED_HASH_CODEC_ID_MIN).toBe(120);
    expect(RESERVED_HASH_CODEC_ID_MAX).toBe(127);
    expect(isReservedHashCodecId(119)).toBe(false);
    expect(isReservedHashCodecId(128)).toBe(false);

    const input = new Uint8Array([0xaa, 0xbb]);
    for (const allowed of [119, 128]) {
      const packed = pack({ codec: { id: allowed }, input });
      expect(parse(packed)).toEqual({ codec: { id: allowed }, input });
      expect(parseEnvelope(packed).inner.codec).toEqual({ id: allowed });
    }

    for (let id = 120; id <= 127; id++) {
      expect(isReservedHashCodecId(id)).toBe(true);
      expect(() => packInnerBody({ codec: { id }, input })).toThrow(/reserved for future hash-addressed/);
      expect(() => pack({ codec: { id }, input })).toThrow(/reserved for future hash-addressed/);

      // Crafted wire bytes with reserved codec ID (1-byte LEB128)
      const rawBody = new Uint8Array([id, 0xaa, 0xbb]);
      expect(() => parseInnerBody(rawBody)).toThrow(/reserved for future hash-addressed/);
      const wireCard = withCheck(rawBody);
      expect(() => parse(wireCard)).toThrow(/reserved for future hash-addressed/);
      expect(() => parseEnvelope(wireCard)).toThrow(/reserved for future hash-addressed/);
    }
  });

  test("rejects ULEB128 values exceeding Number.MAX_SAFE_INTEGER while allowing MAX_SAFE_INTEGER", () => {
    // Number.MAX_SAFE_INTEGER (2^53 - 1) fits in 8 LEB128 bytes with final byte 0x0f
    const maxSafeCard = pack({ codec: { id: Number.MAX_SAFE_INTEGER }, input: new Uint8Array([1]) });
    expect(parse(maxSafeCard).codec).toEqual({ id: Number.MAX_SAFE_INTEGER });

    // 2^53 = 16 * 128^7 -> 8-byte ULEB128: [0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10]
    const overflowBody = new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10, 0x01]);
    expect(() => parseInnerBody(overflowBody)).toThrow(/safe integer/);
    expect(() => parse(withCheck(overflowBody))).toThrow(/safe integer/);
    expect(() => parseEnvelope(withCheck(overflowBody))).toThrow(/safe integer/);

    // Max 8-byte ULEB128 (2^56 - 1)
    const max8ByteBody = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0x01]);
    expect(() => parseInnerBody(max8ByteBody)).toThrow(/safe integer/);
  });

  test("validateWireIss rejects insecure/malformed issuers on both pack and wire parse", () => {
    const enc = new TextEncoder();
    const inner = { codec: { id: 1 }, input: new Uint8Array([1, 2, 3]) };
    const rawBody = packInnerBody(inner);
    const salt = new Uint8Array(16).fill(0x11);
    const kidPrefix = new Uint8Array(8).fill(0x22);
    const sig = new Uint8Array(16).fill(0x33);

    const alwaysInvalid = [
      "",
      "http://evil.example.org",
      "HTTP://evil.example.org/path",
      "ftp://files.example.org",
      "/relative/path",
      "attacker@trusted.example.org",
      "trusted.example.org?foo=1",
      "trusted.example.org#frag",
      "trusted.example.org\\evil",
      "trusted.example.org/a/../b",
      "trusted.example.org/.",
      "trusted.example.org/..",
      "trusted.example.org/a/./b",
      "trusted.example.org/a//b",
      "trusted.example.org/bad space",
      "trusted.example.org/\x00null",
      "trusted.example.org/\r\n",
      "a".repeat(256),
    ];

    for (const badIss of alwaysInvalid) {
      expect(() => validateWireIss(badIss, { allowHttpsScheme: false })).toThrow();
      expect(() => validateWireIss(badIss, { allowHttpsScheme: true })).toThrow();
      expect(() => packAuthHashCheck({ iss: badIss, salt, inner })).toThrow();
      expect(() => encodeKeyRef({ kind: "iss-kid", iss: badIss, kidPrefix })).toThrow();
    }

    // Scheme and trailing slash are accepted when packing (allowHttpsScheme: true),
    // but rejected on wire bytes (allowHttpsScheme: false).
    expect(validateWireIss("https://issuer.example.org/shc2/", { allowHttpsScheme: true })).toBe(
      "issuer.example.org/shc2",
    );
    expect(() => validateWireIss("https://issuer.example.org", { allowHttpsScheme: false })).toThrow();
    expect(() => validateWireIss("issuer.example.org/", { allowHttpsScheme: false })).toThrow();

    // Wire-level parseEnvelope rejects crafted hash-listed and signed cards carrying malicious iss_utf8
    const wireInvalid = [
      "http://evil.example.org",
      "https://issuer.example.org",
      "issuer.example.org/",
      "/relative",
      "a@b.example.org",
      "host.example.org?q=1",
      "host.example.org#frag",
      "host.example.org/a/../b",
      "host.example.org/\t",
    ];

    for (const badWireIss of wireInvalid) {
      const issBytes = enc.encode(badWireIss);
      // Crafted hash-listed card (0x80 0x00 0x01)
      const hlBody = new Uint8Array(4 + issBytes.length + 16 + rawBody.length);
      hlBody[0] = ENVELOPE_SENTINEL_0;
      hlBody[1] = ENVELOPE_SENTINEL_1;
      hlBody[2] = ENVELOPE_HASH_LISTED;
      hlBody[3] = issBytes.length;
      hlBody.set(issBytes, 4);
      hlBody.set(salt, 4 + issBytes.length);
      hlBody.set(rawBody, 4 + issBytes.length + 16);
      expect(() => parseEnvelope(withCheck(hlBody))).toThrow();

      // Crafted signed card (0x80 0x00 0x02) with key_ref 0x00 (iss-kid)
      const sigBody = new Uint8Array(6 + issBytes.length + 8 + 1 + 1 + sig.length + rawBody.length);
      let p = 0;
      sigBody[p++] = ENVELOPE_SENTINEL_0;
      sigBody[p++] = ENVELOPE_SENTINEL_1;
      sigBody[p++] = ENVELOPE_SIGNED;
      sigBody[p++] = AUTH_ALG.ML_DSA_65;
      sigBody[p++] = 0x00; // iss-kid
      sigBody[p++] = issBytes.length;
      sigBody.set(issBytes, p);
      p += issBytes.length;
      sigBody.set(kidPrefix, p);
      p += 8;
      sigBody[p++] = BIND_NONE;
      sigBody[p++] = sig.length;
      sigBody.set(sig, p);
      p += sig.length;
      sigBody.set(rawBody, p);
      expect(() => parseEnvelope(withCheck(sigBody))).toThrow();
    }
  });

  test("validateRegistryEntry rejects reserved codec IDs 120..127 and validates optional digests", () => {
    const sha256Hex = "a".repeat(64);
    const sha384Hex = "b".repeat(96);
    const sha512Hex = "c".repeat(128);

    // Valid entry with optional multi-algorithm digests
    const valid = validateRegistryEntry({
      id: 1,
      name: "demo",
      module: "demo.wasm",
      sha256: sha256Hex,
      digests: {
        sha256: sha256Hex,
        "sha3-256": sha256Hex,
        "blake3-256": sha256Hex,
        sha384: sha384Hex,
        "sha3-384": sha384Hex,
        sha512: sha512Hex,
        "sha3-512": sha512Hex,
      },
      summary: "test",
    });
    expect(valid.digests?.["blake3-256"]).toBe(sha256Hex);

    // Reserved codec IDs 120..127 rejected in registry
    for (let id = 120; id <= 127; id++) {
      expect(() =>
        validateRegistryEntry({ id, name: "bad", module: "bad.wasm", sha256: sha256Hex, summary: "test" }),
      ).toThrow(/reserved for future hash-addressed/);
    }

    // Invalid digests rejected
    for (const badDigests of [
      null,
      [],
      "not-an-object",
      { SHA256: sha256Hex }, // uppercase alg name
      { "x": sha256Hex }, // too short alg name
      { sha256: sha256Hex.toUpperCase() }, // uppercase hex
      { sha256: "a".repeat(62) }, // too short
      { sha256: "a".repeat(65) }, // odd length
      { sha256: "a".repeat(96) }, // wrong length for sha256
      { "blake3-256": "a".repeat(128) }, // wrong length for blake3-256
      { sha384: "b".repeat(64) }, // wrong length for sha384
      { sha512: "c".repeat(96) }, // wrong length for sha512
    ]) {
      expect(() =>
        validateRegistryEntry({
          id: 2,
          name: "demo",
          module: "demo.wasm",
          sha256: sha256Hex,
          digests: badDigests,
          summary: "test",
        }),
      ).toThrow(/digest/);
    }
  });
});
