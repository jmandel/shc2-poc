import { describe, expect, test } from "bun:test";
import {
  AUTH_ALG,
  buildHashDigestInput,
  buildInlineSigInput,
  CHECK_BYTES,
  pack,
  packAuthHashCheck,
  packAuthSigned,
  packInnerBody,
  parse,
  parseEnvelope,
  type KeyRef,
} from "./card.ts";
import { sha256Sync } from "./sha256.ts";

describe("v0.1 unsigned cards (100% backward compatibility)", () => {
  test("single-byte and multi-byte LEB128 codec IDs round-trip identically", () => {
    const input = new Uint8Array([1, 2, 3, 4, 5]);
    for (const id of [1, 7, 127, 128, 300, 16383, 16384, 1_000_000]) {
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

  test("SHA-256 codec reference (including hashes starting with 0x00 or 0x80) round-trips", () => {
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

describe("v0.2 Mode E — online hash-bucket envelope (0x80 0x00 0x01)", () => {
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
    expect(packed[0]).toBe(0x80);
    expect(packed[1]).toBe(0x00);
    expect(packed[2]).toBe(0x01);

    // Legacy v0.1 parse() refuses outer envelope cleanly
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

  test("layer-1 check catches bit flips in issuer, salt, or inner body", () => {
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

describe("v0.2 Mode D — inline agile signature envelope (0x80 0x00 0x02)", () => {
  test("round-trips with iss-kid and 3309-byte ML-DSA-65 signature (multi-byte LEB128 sig_len)", () => {
    const keyRef: KeyRef = {
      kind: "iss-kid",
      iss: "https://issuer.example.org",
      kidPrefix: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    };
    const sig = new Uint8Array(3309).map((_, i) => i & 0xff);
    const hash = new Uint8Array(32).fill(0x33);
    const innerCard = { codec: { sha256: hash }, input: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) };
    const rawBody = packInnerBody(innerCard);

    const packed = packAuthSigned({
      algId: AUTH_ALG.ML_DSA_65,
      keyRef,
      sig,
      inner: innerCard,
    });

    expect(packed[0]).toBe(0x80);
    expect(packed[1]).toBe(0x00);
    expect(packed[2]).toBe(0x02);
    expect(packed[3]).toBe(AUTH_ALG.ML_DSA_65);

    const env = parseEnvelope(packed);
    expect(env.auth.kind).toBe("inline-sig");
    if (env.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(env.auth.algId).toBe(AUTH_ALG.ML_DSA_65);
    expect(env.auth.keyRef).toEqual({
      kind: "iss-kid",
      iss: "issuer.example.org",
      kidPrefix: keyRef.kidPrefix,
    });
    expect(env.auth.sig).toEqual(sig);
    expect(env.inner.codec).toEqual({ sha256: hash });
    expect(env.inner.input).toEqual(innerCard.input);
    expect(env.inner.rawBody).toEqual(rawBody);
    expect(env.auth.sigInput).toEqual(buildInlineSigInput(AUTH_ALG.ML_DSA_65, keyRef, rawBody));
  });

  test("round-trips with key-hint (0x01 || 8 B hint)", () => {
    const keyRef: KeyRef = {
      kind: "key-hint",
      hint: new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x11, 0x22]),
    };
    const sig = new Uint8Array(64).fill(0x77);
    const innerCard = { codec: { id: 300 }, input: new Uint8Array([7, 8, 9]) };

    const packed = packAuthSigned({
      algId: AUTH_ALG.ES256,
      keyRef,
      sig,
      inner: innerCard,
    });
    const env = parseEnvelope(packed);
    expect(env.auth.kind).toBe("inline-sig");
    if (env.auth.kind !== "inline-sig") throw new Error("unreachable");
    expect(env.auth.keyRef).toEqual(keyRef);
    expect(env.inner.codec).toEqual({ id: 300 });
    expect(env.inner.input).toEqual(innerCard.input);
  });

  test("rejects unknown auth envelope tags", () => {
    const body = new Uint8Array([0x80, 0x00, 0x99, 0x01, 0x02]);
    const bad = new Uint8Array([...body, ...sha256Sync(body).subarray(0, CHECK_BYTES)]);
    expect(() => parseEnvelope(bad)).toThrow(/unsupported auth envelope tag/);
  });
});
