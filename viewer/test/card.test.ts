/** The shc2:/ branch of loadBundle: cards decode to the same view model as their samples, and every
 *  way a card can be wrong produces a CardError with a plain message (never another exception). */
import { describe, expect, test } from "bun:test";
import { CardError, lastCard, loadBundle, SAMPLE_CARDS } from "../src/load.ts";
import { SAMPLES } from "../src/generated/samples.ts";
import { CODECS } from "../src/generated/codecs.ts";
const CYCLE_YEAR_ID = CODECS.find((c) => c.name === "cycle-year")!.id;
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { pack, parse } from "../../src/card.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../src/transport.ts";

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
    expect(lastCard).toMatchObject({ codecId: CYCLE_YEAR_ID, codecName: "cycle-year", cardBytes: SAMPLE_CARDS.get(s.name)!.cardBytes });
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
    expect(await failure("b/abcde")).toMatch(/a length no card can have/);
    expect(await failure("b/AB")).toMatch(/does not spell a valid card|cut off|could not read/);
  });
});

describe("cards that do not open say why", () => {
  const digits = SAMPLE_CARDS.get("copper-iud")!.digits;
  const input = parse(digitsToBytes(digits)).input;

  test("truncated by whole blocks: the codec reports a damaged card", async () => {
    const m = await failure(digits.slice(0, digits.length - 17 * 20));
    expect(m).toMatch(/^The cycle-year codec could not read this card: it is damaged, cut off, or was not made for this codec/);
    expect(lastCard).toBeNull();
  });
  test("truncated mid-block: an impossible number of digits", async () => {
    expect(await failure(digits.slice(0, digits.length - 1))).toMatch(/digits, a length no card can have\. It is probably cut off/);
  });
  test("a card naming an unregistered codec id", async () => {
    expect(await failure(bytesToDigits(pack({ codec: { id: 99 }, input })))).toBe(`This card needs codec number 99, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`);
  });
  test("a card naming its codec by hash", async () => {
    expect(await failure(bytesToDigits(pack({ codec: { sha256: new Uint8Array(32).fill(7) }, input })))).toMatch(/names its codec by a SHA-256 hash/);
  });
  test("a hash that is cut off", async () => {
    expect(await failure(bytesToDigits(new Uint8Array([0, 1, 2, 3])))).toMatch(/hash is cut off/);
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
      seen.add(m.replace(/\d+/g, "N").replace(/\(codec message:.*\)/, "").slice(0, 60));
    }
    // several distinct, plain explanations occur
    expect(seen.size).toBeGreaterThanOrEqual(3);
  });
});
