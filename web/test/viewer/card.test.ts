/** The shc2:/ branch of loadBundle: cards decode to the same view model as their samples, and every
 *  way a card can be wrong produces a CardError with a plain message (never another exception). */
import { describe, expect, test } from "bun:test";
import {
  CardError,
  CHECK_FAILED,
  clearCodecWasmCache,
  DEFAULT_ALLOWED_LINKED_ALGS,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_ES384_KID,
  DEMO_JWKS,
  displayIssuer,
  ES384_VERIFIED_DETAIL,
  loadBundle,
  loadRecord,
  resolveAndVerifyShlink,
  SAMPLE_CARDS,
  sourceFromLocation,
} from "../../core/viewer/load.ts";
import { asBufferSource } from "../../../src/encoding.ts";
import { sha256Sync } from "../../../src/sha256.ts";
import { SAMPLES as CYCLE_LOG_SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { stringify, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { CODECS, SAMPLES } from "../../core/viewer/data.ts";
const RAW_CODEC = CODECS.find((c) => c.name === "raw")!;
const MERKLE_CODEC = CODECS.find((c) => c.name === "shc2-merkle")!;
import { transformBundle } from "../../core/viewer/transform.ts";
import { analyse } from "../../core/viewer/derive.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTH_ALG, CHECK_BYTES, MERKLE_CODEC_ID, pack, packAuthHashCheck, packAuthInline, packInnerBody, parse } from "../../../src/card.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../../src/transport.ts";
import { computeSaltedCardHash, exportEcJwk, HASH_BUCKET_JWS_TYP, kidPrefix8, signCardInline } from "../../../src/auth.ts";
import { b64uEncode, encryptShlJwe } from "../../../src/shl.ts";
import { hex } from "../../../src/host.ts";
import { encodeLocalMerkle, getLocalMerkleRuntime } from "../../../src/merkle-local.ts";
import { resetMerkleWasmSingletons } from "../../../src/merkle-wasm.ts";

const MERKLE_RT = await getLocalMerkleRuntime();
const CYCLE_LOG_MANIFEST_SHA256 = MERKLE_RT.manifestHashForDomain("cycle-log")!;

/** Local filesystem fetchFn serving unified Merkle WASM and MKV1 packs from disk (zero network). */
function makeLocalCodecFetch(fallback?: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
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
      return new Response("Not Found", { status: 404 });
    }
    if (fallback) return fallback(input, init);
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

const localCodecFetch = makeLocalCodecFetch();
const sampleBundle = (name: string) =>
  JSON.parse(stringify(toBundle(CYCLE_LOG_SAMPLES.find((s) => s.name === name)!.model)));
const open = (digits: string) => loadBundle({ kind: "shc2", digits }, { fetchFn: localCodecFetch });
const openRecord = (digits: string) => loadRecord({ kind: "shc2", digits }, { fetchFn: localCodecFetch });
async function failure(digits: string): Promise<string> {
  try { await open(digits); } catch (e) {
    expect(e).toBeInstanceOf(CardError);
    return (e as Error).message;
  }
  throw new Error("the card opened");
}

describe("cards that open", () => {
  for (const s of SAMPLES) test(`${s.name}: the card gives the same view model as the sample Bundle`, async () => {
    const rec = await openRecord(SAMPLE_CARDS.get(s.name)!.digits);
    const fromCard = rec.bundle;
    expect(fromCard).toEqual(sampleBundle(s.name));
    const a = transformBundle(fromCard), b = transformBundle(sampleBundle(s.name));
    expect(a.days).toEqual(b.days);
    expect(analyse(a).statements).toEqual(analyse(b).statements);
    expect(rec.card).toMatchObject({ codecId: MERKLE_CODEC_ID, codecName: "cycle-log", codecSha256: CYCLE_LOG_MANIFEST_SHA256, cardBytes: SAMPLE_CARDS.get(s.name)!.cardBytes });
    expect(rec.innerRawBody).toEqual(rec.envelope!.inner.rawBody);
  });

  test("?sample=<name> and #alias decode through the canonical loadFromBytes pipeline", async () => {
    const rec = await loadRecord({ kind: "sample", name: "power-tracker" }, { fetchFn: localCodecFetch });
    expect(rec.card).toMatchObject({ codecId: MERKLE_CODEC_ID, codecName: "cycle-log", cardBytes: SAMPLE_CARDS.get("power-tracker")!.cardBytes });
    expect(rec.envelope).not.toBeNull();
    expect(rec.innerRawBody).toEqual(rec.envelope!.inner.rawBody);
    expect(rec.auth.kind).toBe("unsigned");
    expect(rec.bundle).toEqual(sampleBundle("power-tracker"));

    const aliasRec = await loadRecord({ kind: "alias", name: "cycle-log/copper-iud" }, { fetchFn: localCodecFetch });
    expect(aliasRec.card).toMatchObject({ codecId: MERKLE_CODEC_ID, codecName: "cycle-log", cardBytes: SAMPLE_CARDS.get("copper-iud")!.cardBytes });
    expect(aliasRec.bundle).toEqual(sampleBundle("copper-iud"));

    expect(sourceFromLocation({ hash: "#cgm-agp", search: "" })).toEqual({ kind: "alias", name: "cgm-agp" });
    expect(sourceFromLocation({ hash: "#cgm-agp/libre-14d", search: "" })).toEqual({
      kind: "alias",
      name: "cgm-agp/libre-14d",
    });
    expect(sourceFromLocation({ hash: "#copper-iud", search: "" })).toEqual({ kind: "alias", name: "copper-iud" });
    expect(sourceFromLocation({ hash: "#sample=copper-iud", search: "" })).toEqual({
      kind: "sample",
      name: "copper-iud",
    });
    expect(sourceFromLocation({ hash: "", search: "?sample=power-tracker" })).toEqual({
      kind: "sample",
      name: "power-tracker",
    });
    expect(sourceFromLocation({ hash: "#not-a-known-alias", search: "" })).toEqual({
      kind: "unknown",
      fragment: "not-a-known-alias",
    });
  });

  test("unified shc2-merkle (id: 3) fetches decoder WASM + MKV1 packs on demand, caches, and rejects tampered pack blobs; raw (id: 1) decodes via built-in zero-WASM pass-through", async () => {
    const prevLocation = (globalThis as any).location;
    const fetched: string[] = [];
    const countingFetch = makeLocalCodecFetch() as typeof fetch;
    const spyFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      fetched.push(url);
      return countingFetch(input, init);
    }) as typeof fetch;
    try {
      (globalThis as any).location = {
        href: "https://viewer.example/view/",
        origin: "https://viewer.example",
      };
      clearCodecWasmCache();
      resetMerkleWasmSingletons();
      // 1. Fetch unified shc2-merkle-decode.wasm + cycle-log MKV1 pack once
      const rec1 = await loadRecord({ kind: "sample", name: "minimal" }, { fetchFn: spyFetch, useWorker: false });
      expect(rec1.bundle).toEqual(sampleBundle("minimal"));
      const wasmFetches1 = fetched.filter((u) => u.endsWith(".wasm"));
      expect(wasmFetches1).toEqual(["https://viewer.example/wasm/shc2-merkle-decode.wasm"]);

      // Second decode reuses singleton decoder WASM (zero extra .wasm fetches)
      await loadRecord({ kind: "sample", name: "minimal" }, { fetchFn: spyFetch, useWorker: false });
      expect(fetched.filter((u) => u.endsWith(".wasm")).length).toBe(1);

      // 2. A0 baseline card reuses the SAME unified shc2-merkle-decode.wasm (zero new WASM fetches!)
      const miniBundle = { resourceType: "Bundle", type: "collection", entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }] };
      const encoded = await encodeLocalMerkle({ bundle: miniBundle }, null);
      const fgDigits = bytesToDigits(encoded.cardRaw);
      const fgRec = await loadRecord({ kind: "shc2", digits: fgDigits }, { fetchFn: spyFetch, useWorker: false });
      expect(fgRec.bundle).toEqual(miniBundle);
      expect(fetched.filter((u) => u.endsWith(".wasm")).length).toBe(1);

      // 2b. raw (id: 1) decodes via built-in zero-WASM pass-through with ZERO additional fetches!
      const rawJsonBytes = new TextEncoder().encode(JSON.stringify({ bundle: miniBundle }));
      const rawJsonDigits = bytesToDigits(pack({ codec: { id: RAW_CODEC.id }, input: rawJsonBytes }));
      const beforeRawCount = fetched.length;
      const rjRec = await loadRecord({ kind: "shc2", digits: rawJsonDigits }, { fetchFn: spyFetch, useWorker: false });
      expect(rjRec.bundle).toEqual(miniBundle);
      expect(rjRec.card).toMatchObject({ codecId: 1, codecName: "raw" });
      expect(fetched.length).toBe(beforeRawCount);

      // 3. Tampered MKV1 object bytes are refused by SHA-256 verification
      const tamperFetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("shc2-merkle-decode.wasm")) {
          return new Response(asBufferSource(MERKLE_RT.decodeWasmBytes), {
            status: 200,
            headers: { "content-type": "application/wasm" },
          });
        }
        return new Response(new Uint8Array([0x4d, 0x4b, 0x56, 0x31, 0xff, 0xff]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }) as unknown as typeof fetch;
      resetMerkleWasmSingletons();
      await expect(
        loadRecord({ kind: "shc2", digits: fgDigits }, { fetchFn: tamperFetch, useWorker: false }),
      ).rejects.toThrow(/SHA-256|mismatch|Merkle-v1 decode failed/i);
    } finally {
      clearCodecWasmCache();
      resetMerkleWasmSingletons();
      (globalThis as any).location = prevLocation;
    }
  });
});

describe("the link form", () => {
  for (const name of ["copper-iud", "minimal"]) test(`${name}: shc2:/b/… opens to the same Bundle as the digits`, async () => {
    const bytes = digitsToBytes(SAMPLE_CARDS.get(name)!.digits);
    const link = toLinkText(bytes, "https://example.org/#");
    expect(cardBytesFromText(link)).toEqual(bytes);
    const body = link.slice(link.indexOf("shc2:/") + "shc2:/".length);
    expect(body.startsWith("b/")).toBe(true);
    const rec = await openRecord(body);
    expect(rec.bundle).toEqual(sampleBundle(name));
    expect(rec.card!.bytes).toEqual(bytes);
  });
  test("malformed link text gives a plain message", async () => {
    expect(await failure("b/")).toMatch(/nothing after "shc2:\/b\/"/);
    expect(await failure("b/abc$def")).toMatch(/only letters, digits, "-" and "_"/);
    expect(await failure("b/abcde")).toBe(CHECK_FAILED);
    expect(await failure("b/AB")).toMatch(/does not spell a valid card|cut off|could not read|incomplete/);
  });
});

describe("cards that do not open say why", () => {
  const digits = SAMPLE_CARDS.get("copper-iud")!.digits;
  const input = parse(digitsToBytes(digits)).input;

  test("truncated by whole blocks: the check refuses it", async () => {
    const whole = Math.floor(digits.length / 17) * 17; // the full 7-byte blocks, before the shorter last group
    expect(await failure(digits.slice(0, whole - 17 * 20))).toBe(CHECK_FAILED);
  });
  test("every proper prefix of a card, and a flipped bit, fail the check with the plain message", async () => {
    const card = digitsToBytes(digits);
    for (let n = 1; n < card.length; n++) expect(await failure(bytesToDigits(card.slice(0, n)))).toBe(CHECK_FAILED);
    const flipped = card.slice();
    flipped[100] ^= 0b0000_1000;
    expect(await failure(bytesToDigits(flipped))).toBe(CHECK_FAILED);
    expect(CHECK_FAILED).not.toMatch(/codec/);
  });
  test("a card with a valid check whose input the Merkle decoder cannot read: fails cleanly", async () => {
    const m = await failure(bytesToDigits(pack({ codec: { id: MERKLE_CODEC_ID }, input: input.slice(0, 40) })));
    expect(m).toMatch(/Merkle-v1/i);
  });
  test("truncated mid-block: an impossible number of digits", async () => {
    expect(await failure(digits.slice(0, digits.length - 1))).toBe(CHECK_FAILED);
  });
  test("a card naming an unregistered codec id (e.g. 99 or 4) or malformed Merkle card (id 3)", async () => {
    const nonMerkleInput = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    expect(CODECS.map((c) => c.name)).toEqual(["raw", "shc2-merkle"]);
    expect(await failure(bytesToDigits(pack({ codec: { id: 99 }, input: nonMerkleInput })))).toBe(`This card needs codec number 99, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`);
    expect(await failure(bytesToDigits(pack({ codec: { id: 4 }, input: nonMerkleInput })))).toBe(`This card needs codec number 4, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`);
    expect(await failure(bytesToDigits(pack({ codec: { id: 2 }, input: new Uint8Array([0x53, 0x48, 0x32, 0x00, 0x00]) })))).toMatch(/Merkle-v1 card header is malformed/i);
  });
  test("Merkle cards (id 3) open cleanly for both domain manifests and A0 baseline", async () => {
    const cycleRec = await openRecord(bytesToDigits(pack({ codec: { id: MERKLE_CODEC_ID }, input })));
    expect(cycleRec.bundle).toEqual(sampleBundle("copper-iud"));
    expect(cycleRec.card).toMatchObject({ codecId: MERKLE_CODEC_ID, codecName: "cycle-log", codecSha256: CYCLE_LOG_MANIFEST_SHA256 });

    const miniBundle = { resourceType: "Bundle", type: "collection", entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }] };
    const encoded = await encodeLocalMerkle({ bundle: miniBundle }, null);
    const fhirRec = await openRecord(bytesToDigits(encoded.cardRaw));
    expect(fhirRec.bundle).toEqual(miniBundle);
    expect(fhirRec.card).toMatchObject({ codecId: MERKLE_CODEC_ID });
    expect(MERKLE_CODEC.id).toBe(MERKLE_CODEC_ID);
  });
  test("a card naming an unregistered codec by hash", async () => {
    const nonMerkleInput = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    expect(await failure(bytesToDigits(pack({ codec: { sha256: new Uint8Array(32).fill(7) }, input: nonMerkleInput })))).toMatch(/names its codec by a SHA-256 hash/);
  });
  test("a hash that is cut off", async () => {
    const head = new Uint8Array([0, 1, 2, 3]);
    const card = new Uint8Array([...head, ...sha256Sync(head).subarray(0, CHECK_BYTES)]);
    expect(await failure(bytesToDigits(card))).toMatch(/cut off|incomplete/i);
  });
  test("nothing after the scheme, and characters that are not digits", async () => {
    expect(await failure("")).toMatch(/nothing after "shc2:\/"/);
    expect(await failure("12345abc")).toMatch(/must be digits only/);
  });
  test("random digit strings of many lengths", async () => {
    let seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const seen = new Set<string>();
    for (let k = 0; k < 200; k++) {
      const len = Math.floor(rand() * 400);
      let d = "";
      for (let i = 0; i < len; i++) d += Math.floor(rand() * 10);
      const m = await failure(d);
      expect(m.length).toBeGreaterThan(20);
      seen.add(m);
    }
    // random digits are a cut or changed card: the wrong length, or a failed 2-byte check
    // (a random card passes the check 1 time in 65,536, so none of these 200 should)
    expect([...seen]).toEqual([CHECK_FAILED]);
  });
});

describe("offline ES384 inline-signed QR demo card", () => {
  test("ips-full/us-polypharmacy-ips verifies offline with ES384 (alg_id 4, classical) and fits <= Version 25-L", async () => {
    const card = DEMO_CARDS.find((c) => c.id === "ips-full/us-polypharmacy-ips");
    expect(card).toBeDefined();
    expect(card!.kind).toBe("signed");
    expect(card!.isLinkForm).toBe(false);
    expect(card!.modeBadge).toContain("ES384");
    expect(card!.qrL).not.toBeNull();
    expect(card!.qrL!).toBeLessThanOrEqual(25);

    // Multi-key DEMO_JWKS carries both AKP ML-DSA-65 and EC P-384 ES384 public keys
    expect(DEMO_JWKS.keys.some((k) => k.kty === "AKP" && k.alg === "ML-DSA-65")).toBe(true);
    expect(DEMO_JWKS.keys.some((k) => k.kty === "EC" && k.crv === "P-384" && k.alg === "ES384")).toBe(true);

    // Verifies completely offline (no network, uses embedded DEMO_JWKS via default demoFetch)
    const rec = await loadRecord({ kind: "shc2", digits: card!.cardBody });
    expect(rec.auth.kind).toBe("signed-ok");
    if (rec.auth.kind === "signed-ok") {
      expect(rec.auth.status).toBe("ok");
      expect(rec.auth.algId).toBe(4);
      expect(rec.auth.algName).toBe("ES384");
      expect(rec.auth.postQuantum).toBe(false);
      expect(rec.auth.sigBytes).toBe(96);
      expect(rec.auth.engine).toBe("Browser WebCrypto");
      expect(rec.auth.kid).toBe(DEMO_ISSUER_ES384_KID);
      expect(rec.auth.label).toContain(DEMO_ISSUER);
      expect(rec.auth.detail).toBe(ES384_VERIFIED_DETAIL);
    }
    expect(rec.bundle?.resourceType).toBe("Bundle");
    expect(rec.bundle.entry.length).toBe(39);

    // 1-bit tamper inside the 96 B ES384 signature (with recomputed 2-byte check) -> loud signed-invalid, still decodes
    const tampered = digitsToBytes(card!.cardBody).slice();
    const sigPos = tampered.length - 2 - rec.envelope!.inner.rawBody.length - 10;
    tampered[sigPos] ^= 0x01;
    const body = tampered.subarray(0, tampered.length - 2);
    tampered.set(sha256Sync(body).subarray(0, 2), body.length);
    const badRec = await loadRecord({ kind: "shc2", digits: bytesToDigits(tampered) });
    expect(badRec.auth.kind).toBe("signed-invalid");
    expect(badRec.auth.loud).toBe(true);
    if (badRec.auth.kind === "signed-invalid") {
      expect(badRec.auth.status).toBe("bad-sig");
      expect(badRec.auth.algName).toBe("ES384");
      expect(badRec.auth.postQuantum).toBe(false);
    }
    expect(badRec.bundle?.entry?.length).toBe(39);
  });
});

const SECURITY_MINI_BUNDLE = {
  resourceType: "Bundle" as const,
  type: "collection",
  entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0", birthDate: "1991-05-15" } }],
};
const SECURITY_MINI_INNER = packInnerBody({
  codec: { id: MERKLE_CODEC_ID },
  input: (await encodeLocalMerkle({ bundle: SECURITY_MINI_BUNDLE }, null)).bytes,
});

describe("cryptographic agility & security hardening (P0/P1)", () => {
  const miniBundle = SECURITY_MINI_BUNDLE;
  const miniInner = SECURITY_MINI_INNER;

  test("displayIssuer strips only https:// and trailing /, never http://", () => {
    expect(displayIssuer("https://clinic.example")).toBe("clinic.example");
    expect(displayIssuer("HTTPS://clinic.example/")).toBe("clinic.example");
    expect(displayIssuer("https://clinic.example/org///")).toBe("clinic.example/org");
    expect(displayIssuer("http://evil.example")).toBe("http://evil.example");
    expect(displayIssuer("HTTP://evil.example/")).toBe("HTTP://evil.example");
    expect(displayIssuer("lab.smarthealth.cards")).toBe("lab.smarthealth.cards");
  });

  test("top-level inline card with unknown future alg_id=5 offline returns unsupported-alg (caution, not unreachable) without fetching WASM", async () => {
    const futureCard = packAuthInline({
      algId: 5,
      keyRef: { kind: "iss-kid", iss: "future-clinic.example", kidPrefix: new Uint8Array(8).fill(0xab) },
      sig: new Uint8Array(666).fill(0x55),
      inner: miniInner,
    });
    let fetchCount = 0;
    const offlineFetch = (async () => {
      fetchCount++;
      throw new Error("offline: network disabled");
    }) as unknown as typeof fetch;

    const prevLocation = (globalThis as any).location;
    try {
      // Simulate browser HTTP offline environment where loadVerifierWasm would try to fetch verify/ml-dsa-65.wasm
      (globalThis as any).location = {
        href: "https://viewer.example/view/",
        origin: "https://viewer.example",
      };
      const rec = await loadRecord(
        { kind: "shc2", digits: bytesToDigits(futureCard) },
        { fetchFn: makeLocalCodecFetch(offlineFetch), forceWasm: true, useWorker: false },
      );
      expect(fetchCount).toBe(0);
      expect(rec.auth.kind).toBe("signed-unchecked");
      expect(rec.auth.trustLevel).toBe("caution");
      expect(rec.auth.loud).toBe(false);
      if (rec.auth.kind === "signed-unchecked") {
        expect(rec.auth.status).toBe("unsupported-alg");
        expect(rec.auth.algId).toBe(5);
        expect(rec.auth.algName).toBe("alg-5");
        expect(rec.auth.postQuantum).toBe(false);
        expect(rec.auth.engine).toBeUndefined();
      }
      expect(rec.bundle).toEqual(miniBundle);
    } finally {
      (globalThis as any).location = prevLocation;
    }
  });

  test("LoadOptions.allowedAlgs=[ML_DSA_65] rejects an ES384 inline card with unsupported-alg (caution) without touching network or WASM", async () => {
    const card = DEMO_CARDS.find((c) => c.id === "ips-full/us-polypharmacy-ips")!;
    let fetchCount = 0;
    const noFetch = (async () => {
      fetchCount++;
      throw new Error("should not fetch network or WASM");
    }) as unknown as typeof fetch;

    const prevLocation = (globalThis as any).location;
    try {
      (globalThis as any).location = {
        href: "https://viewer.example/view/",
        origin: "https://viewer.example",
      };
      const rec = await loadRecord(
        { kind: "shc2", digits: card.cardBody },
        { fetchFn: makeLocalCodecFetch(noFetch), allowedAlgs: [AUTH_ALG.ML_DSA_65], forceWasm: true, useWorker: false },
      );
      expect(fetchCount).toBe(0);
      expect(rec.auth.kind).toBe("signed-unchecked");
      expect(rec.auth.trustLevel).toBe("caution");
      expect(rec.auth.loud).toBe(false);
      if (rec.auth.kind === "signed-unchecked") {
        expect(rec.auth.status).toBe("unsupported-alg");
        expect(rec.auth.algId).toBe(AUTH_ALG.ES384);
        expect(rec.auth.algName).toBe("ES384");
        expect(rec.auth.engine).toBeUndefined();
      }
      expect(rec.bundle?.resourceType).toBe("Bundle");
    } finally {
      (globalThis as any).location = prevLocation;
    }
  });

  test("resolveAndVerifyShlink defaults to PQ-only allowedLinkedAlgs, rejecting ES384 linked shc2 until caller opts in; future alg_id=5 returns unsupported-alg offline", async () => {
    expect(DEFAULT_ALLOWED_LINKED_ALGS).toEqual([AUTH_ALG.ML_DSA_65]);

    const ecPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-384" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const ecJwk = await exportEcJwk(ecPair.publicKey);
    const kp8 = await kidPrefix8(ecJwk.kid!);
    const issuer = "pq-policy-clinic.example";
    const es384LinkedCard = await signCardInline({
      card: miniInner,
      privateKey: ecPair.privateKey,
      algId: AUTH_ALG.ES384,
      keyRef: { kind: "iss-kid", iss: issuer, kidPrefix: kp8 },
      previewInnerBody: miniInner,
    });
    const futureLinkedCard = packAuthInline({
      algId: 5,
      keyRef: { kind: "iss-kid", iss: issuer, kidPrefix: kp8 },
      sig: new Uint8Array(666).fill(0x5a),
      inner: miniInner,
    });

    const shlKey = new Uint8Array(32).fill(0x21);
    const shlKeyB64u = b64uEncode(shlKey);
    const es384Jwe = await encryptShlJwe(es384LinkedCard, shlKey, "application/shc2");
    const futureJwe = await encryptShlJwe(futureLinkedCard, shlKey, "application/shc2");

    const fetchedUrls: string[] = [];
    const customFetch = (async (input: RequestInfo | URL) => {
      const url = (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).split("?")[0]!;
      fetchedUrls.push(url);
      if (url === "https://shl.example/es384.jwe") return new Response(es384Jwe, { status: 200 });
      if (url === "https://shl.example/future.jwe") return new Response(futureJwe, { status: 200 });
      if (url === `https://${issuer}/.well-known/jwks.json`) {
        return new Response(JSON.stringify({ keys: [ecJwk] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    const prevLocation = (globalThis as any).location;
    try {
      (globalThis as any).location = {
        href: "https://viewer.example/view/",
        origin: "https://viewer.example",
      };

      // 1. Default PQ-only policy rejects ES384 linked card with unsupported-alg (caution, NOT verified, NO WASM/JWKS fetch)
      fetchedUrls.length = 0;
      const defaultRes = await resolveAndVerifyShlink(
        { url: "https://shl.example/es384.jwe", key: shlKeyB64u, flag: "U" },
        { fetchFn: makeLocalCodecFetch(customFetch), innerRawBody: miniInner, forceWasm: true, useWorker: false },
      );
      expect(fetchedUrls).toEqual(["https://shl.example/es384.jwe"]);
      expect(defaultRes.verifiedShc2).toBeNull();
      expect(defaultRes.remoteShc2?.status).toBe("unsupported-alg");
      expect(defaultRes.remoteShc2?.engine).toBeNull();
      expect(defaultRes.resolvedFiles[0]!.trust.kind).toBe("linked-signed-unchecked");
      expect(defaultRes.resolvedFiles[0]!.trust.trustLevel).toBe("caution");
      expect(defaultRes.resolvedFiles[0]!.trust.loud).toBe(false);
      expect(defaultRes.primaryBundle).toEqual(miniBundle);

      // 2. Explicit opt-in with allowedLinkedAlgs: [ML_DSA_65, ES384] verifies ES384 linked card
      fetchedUrls.length = 0;
      const optInRes = await resolveAndVerifyShlink(
        { url: "https://shl.example/es384.jwe", key: shlKeyB64u, flag: "U" },
        {
          fetchFn: makeLocalCodecFetch(customFetch),
          jwks: { keys: [ecJwk] },
          jwksIssuer: issuer,
          allowedLinkedAlgs: [AUTH_ALG.ML_DSA_65, AUTH_ALG.ES384],
          innerRawBody: miniInner,
          useWorker: false,
        },
      );
      expect(optInRes.verifiedShc2?.valid).toBe(true);
      expect(optInRes.verifiedShc2?.status).toBe("ok");
      expect(optInRes.verifiedShc2?.algName).toBe("ES384");
      expect(optInRes.verifiedShc2?.engine).toBe("Browser WebCrypto");
      expect(optInRes.resolvedFiles[0]!.trust.kind).toBe("linked-signed-bound");
      expect(optInRes.resolvedFiles[0]!.trust.trustLevel).toBe("positive");

      // 3. Unknown future alg_id=5 linked card offline -> unsupported-alg (caution, NO WASM/JWKS fetch)
      fetchedUrls.length = 0;
      const futureRes = await resolveAndVerifyShlink(
        { url: "https://shl.example/future.jwe", key: shlKeyB64u, flag: "U" },
        { fetchFn: makeLocalCodecFetch(customFetch), innerRawBody: miniInner, forceWasm: true, useWorker: false },
      );
      expect(fetchedUrls).toEqual(["https://shl.example/future.jwe"]);
      expect(futureRes.verifiedShc2).toBeNull();
      expect(futureRes.remoteShc2?.status).toBe("unsupported-alg");
      expect(futureRes.remoteShc2?.engine).toBeNull();
      expect(futureRes.resolvedFiles[0]!.trust.kind).toBe("linked-signed-unchecked");
      expect(futureRes.resolvedFiles[0]!.trust.trustLevel).toBe("caution");
      expect(futureRes.resolvedFiles[0]!.trust.loud).toBe(false);
    } finally {
      (globalThis as any).location = prevLocation;
    }

    // 4. allowInsecureHttp defaults to false (rejects http:// SHL URL) and can be explicitly enabled
    const httpFetch = (async () => new Response(es384Jwe, { status: 200 })) as unknown as typeof fetch;
    await expect(
      resolveAndVerifyShlink(
        { url: "http://local-shl.example/es384.jwe", key: shlKeyB64u, flag: "U" },
        { fetchFn: httpFetch, innerRawBody: miniInner, useWorker: false },
      ),
    ).rejects.toThrow(/https/i);
    const httpAllowedRes = await resolveAndVerifyShlink(
      { url: "http://local-shl.example/es384.jwe", key: shlKeyB64u, flag: "U" },
      { fetchFn: httpFetch, allowInsecureHttp: true, innerRawBody: miniInner, useWorker: false },
    );
    expect(httpAllowedRes.primaryBundle).toEqual(miniBundle);
  });

  test("hash-listed bucket JWS with future alg ML-DSA-87 or disallowed allowedBucketAlgs returns caution unsupported-alg (NOT loud forgery)", async () => {
    const salt = new Uint8Array(16).fill(0x99);
    const hashHex = hex(await computeSaltedCardHash(salt, miniInner));
    const prefix = hashHex.slice(0, 4);
    const issuer = "future-bucket.example";
    const cardBytes = packAuthHashCheck({ iss: issuer, salt, inner: miniInner });
    const digits = bytesToDigits(cardBytes);

    const enc = new TextEncoder();
    const makeBucketJws = (alg: string) => {
      const h = b64uEncode(enc.encode(JSON.stringify({ alg, typ: HASH_BUCKET_JWS_TYP, kid: "future-kid-1" })));
      const p = b64uEncode(
        enc.encode(
          JSON.stringify({
            iss: `https://${issuer}`,
            prefix,
            iat: Math.floor(Date.now() / 1000),
            hashes: [hashHex],
          }),
        ),
      );
      const s = b64uEncode(new Uint8Array(4627).fill(0x33));
      return `${h}.${p}.${s}`;
    };

    // 1. Future algorithm ML-DSA-87 in bucket JWS -> caution unsupported-alg (NOT loud bad-list-sig!)
    const mlDsa87Jws = makeBucketJws("ML-DSA-87");
    const futureBucketFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === `https://${issuer}/.well-known/shc2-hashes/${prefix}.json`) {
        return new Response(JSON.stringify({ jws: mlDsa87Jws }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === `https://${issuer}/.well-known/jwks.json`) {
        return new Response(JSON.stringify(DEMO_JWKS), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const recFuture = await loadRecord(
      { kind: "shc2", digits },
      { fetchFn: futureBucketFetch, jwks: DEMO_JWKS, jwksIssuer: issuer, useWorker: false },
    );
    expect(recFuture.auth.kind).toBe("hash-listed-unchecked");
    expect(recFuture.auth.trustLevel).toBe("caution");
    expect(recFuture.auth.loud).toBe(false);
    if (recFuture.auth.kind === "hash-listed-unchecked") {
      expect(recFuture.auth.status).toBe("unsupported-alg");
      expect(recFuture.auth.algName).toBe("ML-DSA-87");
      expect(recFuture.auth.label).toContain(issuer);
    }
    expect(recFuture.bundle).toEqual(miniBundle);

    // 2. ML-DSA-65 bucket disallowed by caller's allowedBucketAlgs: ["ML-DSA-87"] -> caution unsupported-alg (without WASM)
    const mlDsa65Jws = makeBucketJws("ML-DSA-65");
    const policyBucketFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === `https://${issuer}/.well-known/shc2-hashes/${prefix}.json`) {
        return new Response(JSON.stringify({ jws: mlDsa65Jws }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    const recDisallowed = await loadRecord(
      { kind: "shc2", digits },
      {
        fetchFn: policyBucketFetch,
        jwks: DEMO_JWKS,
        jwksIssuer: issuer,
        allowedBucketAlgs: ["ML-DSA-87"],
        useWorker: false,
      },
    );
    expect(recDisallowed.auth.kind).toBe("hash-listed-unchecked");
    expect(recDisallowed.auth.trustLevel).toBe("caution");
    expect(recDisallowed.auth.loud).toBe(false);
    if (recDisallowed.auth.kind === "hash-listed-unchecked") {
      expect(recDisallowed.auth.status).toBe("unsupported-alg");
      expect(recDisallowed.auth.engine).toBeUndefined();
    }
    expect(recDisallowed.bundle).toEqual(miniBundle);

    // 3. Linked hash-listed application/shc2 with future alg ML-DSA-87 -> caution linked-hash-listed-unchecked
    const shlKey = new Uint8Array(32).fill(0x44);
    const linkedHlJwe = await encryptShlJwe(cardBytes, shlKey, "application/shc2");
    const linkedBucketFetch = (async (input: RequestInfo | URL) => {
      const url = (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).split("?")[0]!;
      if (url === "https://shl.example/hl-future.jwe") return new Response(linkedHlJwe, { status: 200 });
      return futureBucketFetch(input);
    }) as typeof fetch;
    const linkedHlRes = await resolveAndVerifyShlink(
      { url: "https://shl.example/hl-future.jwe", key: b64uEncode(shlKey), flag: "U" },
      { fetchFn: linkedBucketFetch, jwks: DEMO_JWKS, jwksIssuer: issuer, useWorker: false },
    );
    expect(linkedHlRes.resolvedFiles[0]!.trust.kind).toBe("linked-hash-listed-unchecked");
    expect(linkedHlRes.resolvedFiles[0]!.trust.trustLevel).toBe("caution");
    expect(linkedHlRes.resolvedFiles[0]!.trust.loud).toBe(false);
    expect(linkedHlRes.resolvedFiles[0]!.hashListAuth?.kind).toBe("hash-listed-unchecked");
    if (linkedHlRes.resolvedFiles[0]!.hashListAuth?.kind === "hash-listed-unchecked") {
      expect(linkedHlRes.resolvedFiles[0]!.hashListAuth.status).toBe("unsupported-alg");
    }
  });
});
