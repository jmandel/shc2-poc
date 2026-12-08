import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  exportAkpJwk,
  exportEcJwk,
  jwkThumbprint,
  kidPrefix8,
  signCardInline,
  verifyCardInline,
} from "../../src/auth.ts";
import { AUTH_ALG, pack, packInnerBody, parse, parseEnvelope } from "../../src/card.ts";
import {
  canDecodeWithoutWasm,
  CodecError,
  decodeRawBytes,
  encodeRawBytes,
  hexToBytes,
  RAW_CODEC_ID,
  RAW_CODEC_INFO,
} from "../../src/host.ts";

const CODEC_DIR = import.meta.dir;

describe("raw (built-in id: 1) zero-WASM arbitrary bytes & FHIR JSON convention", () => {
  test("canDecodeWithoutWasm returns true for id: 1 and false for other codecs", () => {
    expect(RAW_CODEC_ID).toBe(1);
    expect(canDecodeWithoutWasm({ id: 1 })).toBe(true);
    expect(canDecodeWithoutWasm({ id: 2 })).toBe(false);
    expect(canDecodeWithoutWasm({ sha256: new Uint8Array(32) })).toBe(false);
  });

  test("round-trips minimal.json FHIR Bundle losslessly with 0 WASM RAM", () => {
    const minimalText = readFileSync(join(CODEC_DIR, "examples/minimal.json"), "utf8");
    const enc = encodeRawBytes(minimalText);
    expect(enc.memoryBytes).toBe(0);
    expect(enc.bytes).toEqual(new TextEncoder().encode(minimalText));

    const card = pack({ codec: { id: RAW_CODEC_ID }, input: enc.bytes });
    const parsed = parse(card);
    expect(parsed.codec).toEqual({ id: 1 });

    const dec = decodeRawBytes(parsed.input);
    expect(dec.memoryBytes).toBe(0);
    expect(dec.info).toEqual(RAW_CODEC_INFO);
    expect(dec.rawBytes).toEqual(enc.bytes);
    expect(dec.text).toBe(minimalText);
    expect(dec.bundle?.resourceType).toBe("Bundle");
    expect(dec.bundle?.entry?.[0]?.fullUrl).toBe("https://ehr.example.org/fhir/Patient/pat-1");
  });

  test("supports arbitrary binary payloads (PDF, PNG, random bytes, XML, empty) without JSON restriction", () => {
    const cases: Uint8Array[] = [
      new Uint8Array([]),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe]),
      new TextEncoder().encode("%PDF-1.7\n%binary-pdf-body\n%%EOF\n"),
      new TextEncoder().encode("<ClinicalDocument xmlns='urn:hl7-org:v3'/>"),
      new TextEncoder().encode('{"arbitrary":"non-fhir-json","count":42}'),
      new Uint8Array([0x7b, 0xff, 0xfe, 0x00, 0x7d]), // starts with '{' but invalid UTF-8
    ];
    for (const payload of cases) {
      const enc = encodeRawBytes(payload);
      expect(enc.bytes).toEqual(payload);
      const card = pack({ codec: { id: RAW_CODEC_ID }, input: enc.bytes });
      const dec = decodeRawBytes(parse(card).input);
      expect(dec.rawBytes).toEqual(payload);
      expect(dec.bundle).toBeUndefined();
      expect(dec.shlink).toBeUndefined();
      expect(dec.text).toBe("");
      expect(dec.memoryBytes).toBe(0);
    }
  });

  test("authenticates arbitrary binary bytes with inline ML-DSA-65 and ES384 signatures", async () => {
    const binaryPdf = new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0xff, 0xde, 0xad, 0xbe, 0xef,
    ]);
    const inner = packInnerBody({ codec: { id: RAW_CODEC_ID }, input: binaryPdf });

    // ML-DSA-65
    const pqKp = (await crypto.subtle.generateKey({ name: "ML-DSA-65" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pqJwk = await exportAkpJwk(pqKp.publicKey);
    const pqKid = await jwkThumbprint(pqJwk);
    pqJwk.kid = pqKid;
    const pqSigned = await signCardInline({
      card: inner,
      privateKey: pqKp.privateKey,
      keyRef: { kind: "iss-kid", iss: "issuer.example.org", kidPrefix: await kidPrefix8(pqKid) },
    });
    const pqEnv = parseEnvelope(pqSigned);
    expect(pqEnv.auth.kind).toBe("inline-sig");
    const pqVerified = await verifyCardInline(pqEnv, { jwks: { keys: [pqJwk] } });
    expect(pqVerified.status).toBe("ok");
    const pqDecoded = decodeRawBytes(pqEnv.inner.input);
    expect(pqDecoded.rawBytes).toEqual(binaryPdf);

    // ES384
    const ecKp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
    const ecJwk = await exportEcJwk(ecKp.publicKey);
    const ecKid = await jwkThumbprint(ecJwk);
    ecJwk.kid = ecKid;
    const ecSigned = await signCardInline({
      card: inner,
      algId: AUTH_ALG.ES384,
      privateKey: ecKp.privateKey,
      keyRef: { kind: "iss-kid", iss: "issuer.example.org", kidPrefix: await kidPrefix8(ecKid) },
    });
    const ecEnv = parseEnvelope(ecSigned);
    expect(ecEnv.auth.kind).toBe("inline-sig");
    const ecVerified = await verifyCardInline(ecEnv, { jwks: { keys: [ecJwk] } });
    expect(ecVerified.status).toBe("ok");
    expect(decodeRawBytes(ecEnv.inner.input).rawBytes).toEqual(binaryPdf);
  });

  test("enforces host maxInputBytes / maxOutputBytes policy limits", () => {
    const big = new Uint8Array(64);
    expect(() => decodeRawBytes(big, { maxInputBytes: 32 })).toThrow(CodecError);
    expect(() => decodeRawBytes(big, { maxOutputBytes: 32 })).toThrow(CodecError);
    expect(() => encodeRawBytes(big, { maxInputBytes: 32 })).toThrow(CodecError);
  });

  test("verifies all checked vectors in vectors/passthrough.json", () => {
    const vecFile = JSON.parse(readFileSync(join(CODEC_DIR, "vectors/passthrough.json"), "utf8"));
    for (const v of vecFile.vectors) {
      const wire = v.wireHex ? hexToBytes(v.wireHex) : new Uint8Array(0);
      const dec = decodeRawBytes(wire);
      expect(dec.rawBytes).toEqual(wire);
      if (v.expectFhirBundle) expect(dec.bundle?.resourceType).toBe("Bundle");
      if (v.expectFhirBundle === false) expect(dec.bundle).toBeUndefined();
      if (v.expectShlink) expect(dec.shlink?.url).toBeTruthy();
    }
  });
});
