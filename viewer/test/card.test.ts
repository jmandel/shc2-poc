/** The shc2:/ branch of loadBundle: cards decode to the same view model as their samples, and every
 *  way a card can be wrong produces a CardError with a plain message (never another exception). */
import { describe, expect, test } from "bun:test";
import {
  CardError,
  CHECK_FAILED,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_ES384_KID,
  DEMO_JWKS,
  ES384_VERIFIED_DETAIL,
  lastCard,
  loadBundle,
  loadRecord,
  SAMPLE_CARDS,
} from "../src/load.ts";
import { sha256Sync } from "../../src/sha256.ts";
import { SAMPLES } from "../src/generated/samples.ts";
import { BUNDLED_HASH_CODECS, CODECS } from "../src/generated/codecs.ts";
const CYCLE_LOG = BUNDLED_HASH_CODECS.find((c) => c.name === "cycle-log")!;
const CYCLE_LOG_SHA256 = Uint8Array.from(CYCLE_LOG.sha256.match(/../g)!.map((h) => parseInt(h, 16)));
const FHIR_GENERIC = CODECS.find((c) => c.name === "fhir-generic")!;
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { CHECK_BYTES, pack, parse } from "../../src/card.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../src/transport.ts";
import { encodeGenericWire } from "../../codecs/fhir-generic/wire.ts";

const sampleBundle = (name: string) => JSON.parse(new TextDecoder().decode(Bun.gunzipSync(Buffer.from(SAMPLES.find((s) => s.name === name)!.gz, "base64"))));
const open = (digits: string) => loadBundle({ kind: "shc2", digits });
async function failure(digits: string): Promise<string> {
  try { await open(digits); } catch (e) {
    expect(e).toBeInstanceOf(CardError);
    return (e as Error).message;
  }
  throw new Error("the card opened");
}

describe("cards that open", () => {
  for (const s of SAMPLES) test(`${s.name}: the card gives the same view model as the sample Bundle`, async () => {
    const fromCard = await open(SAMPLE_CARDS.get(s.name)!.digits);
    expect(fromCard).toEqual(sampleBundle(s.name));
    const a = transformBundle(fromCard), b = transformBundle(sampleBundle(s.name));
    expect(a.days).toEqual(b.days);
    expect(analyse(a).statements).toEqual(analyse(b).statements);
    expect(lastCard).toMatchObject({ codecId: null, codecName: "cycle-log", codecSha256: CYCLE_LOG.sha256, cardBytes: SAMPLE_CARDS.get(s.name)!.cardBytes });
  });
});

describe("the link form", () => {
  for (const name of ["copper-iud", "minimal"]) test(`${name}: shc2:/b/… opens to the same Bundle as the digits`, async () => {
    const bytes = digitsToBytes(SAMPLE_CARDS.get(name)!.digits);
    const link = toLinkText(bytes, "https://example.org/#");
    expect(cardBytesFromText(link)).toEqual(bytes);
    const body = link.slice(link.indexOf("shc2:/") + "shc2:/".length);
    expect(body.startsWith("b/")).toBe(true);
    expect(await open(body)).toEqual(sampleBundle(name));
    expect(lastCard!.bytes).toEqual(bytes);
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
    expect(lastCard).toBeNull();
  });
  test("every proper prefix of a card, and a flipped bit, fail the check with the plain message", async () => {
    const card = digitsToBytes(digits);
    for (let n = 1; n < card.length; n++) expect(await failure(bytesToDigits(card.slice(0, n)))).toBe(CHECK_FAILED);
    const flipped = card.slice();
    flipped[100] ^= 0b0000_1000;
    expect(await failure(bytesToDigits(flipped))).toBe(CHECK_FAILED);
    expect(CHECK_FAILED).not.toMatch(/codec/);
  });
  test("a card with a valid check whose input the codec cannot read: the codec says so", async () => {
    const m = await failure(bytesToDigits(pack({ codec: { sha256: CYCLE_LOG_SHA256 }, input: input.slice(0, 40) })));
    expect(m).toMatch(/^The cycle-log codec could not read this card: it is damaged, cut off, or was not made for this codec/);
  });
  test("truncated mid-block: an impossible number of digits", async () => {
    expect(await failure(digits.slice(0, digits.length - 1))).toBe(CHECK_FAILED);
  });
  test("a card naming an unregistered codec id (including retired id 2)", async () => {
    expect(CODECS.map((c) => c.name)).toEqual(["fhir-generic"]);
    expect(await failure(bytesToDigits(pack({ codec: { id: 99 }, input })))).toBe(`This card needs codec number 99, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`);
    expect(await failure(bytesToDigits(pack({ codec: { id: 2 }, input })))).toBe(`This card needs codec number 2, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`);
  });
  test("a card naming a bundled or registered codec by its SHA-256 hash opens offline", async () => {
    const bundle = await open(bytesToDigits(pack({ codec: { sha256: CYCLE_LOG_SHA256 }, input })));
    expect(bundle).toEqual(sampleBundle("copper-iud"));
    expect(lastCard).toMatchObject({ codecId: null, codecName: "cycle-log", codecSha256: CYCLE_LOG.sha256 });

    const fhirDigest = Uint8Array.from(FHIR_GENERIC.sha256.match(/../g)!.map((h) => parseInt(h, 16)));
    const miniBundle = { resourceType: "Bundle", type: "collection", entry: [{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }] };
    const encoded = encodeGenericWire(miniBundle, { compress: "none", preserveIds: true });
    const decoded = await open(bytesToDigits(pack({ codec: { sha256: fhirDigest }, input: encoded.payload })));
    expect(decoded).toEqual(miniBundle);
    expect(lastCard).toMatchObject({ codecId: FHIR_GENERIC.id, codecName: "fhir-generic", codecSha256: FHIR_GENERIC.sha256 });
  });
  test("a card naming an unregistered codec by hash", async () => {
    expect(await failure(bytesToDigits(pack({ codec: { sha256: new Uint8Array(32).fill(7) }, input })))).toMatch(/names its codec by a SHA-256 hash/);
  });
  test("a hash that is cut off", async () => {
    const head = new Uint8Array([0, 1, 2, 3]);
    const card = new Uint8Array([...head, ...sha256Sync(head).subarray(0, CHECK_BYTES)]);
    expect(await failure(bytesToDigits(card))).toMatch(/hash is cut off/);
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
  test("childhood-vaccines-es384 verifies offline with ES384 (alg_id 4, classical transitional) and fits <= Version 25-L", async () => {
    const card = DEMO_CARDS.find((c) => c.id === "childhood-vaccines-es384");
    expect(card).toBeDefined();
    expect(card!.kind).toBe("signed");
    expect(card!.isLinkForm).toBe(false);
    expect(card!.modeBadge).toBe("Signed QR · ES384 (transitional)");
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
      expect(rec.auth.engine).toBe("Native WebCrypto");
      expect(rec.auth.kid).toBe(DEMO_ISSUER_ES384_KID);
      expect(rec.auth.label).toBe(`Signed by ${DEMO_ISSUER} (ES384 · classical transitional)`);
      expect(rec.auth.detail).toBe(ES384_VERIFIED_DETAIL);
    }
    expect(rec.bundle?.resourceType).toBe("Bundle");
    expect(rec.bundle.entry.length).toBe(43);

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
    expect(badRec.bundle?.entry?.length).toBe(43);
  });
});
