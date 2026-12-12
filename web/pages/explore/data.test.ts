import { expect, test } from "bun:test";
import shape from "../../../cards/bp-smbp.json";
import { compileShape } from "../../../src/card-shape.ts";
import { encodeLocalMerkle, decodeLocalMerkle } from "../../../src/merkle-local.ts";
import { qrVersionForBytes } from "../../../src/transport.ts";
import { diffLex, parseLex } from "../../../tools/rigidity/json-lex.ts";
import { addCodings, pressureSeries } from "./data.ts";

test("The capacity slider extends the same series and changes actual QR fit", async () => {
  const short = pressureSeries(14),
    long = pressureSeries(730);
  expect(JSON.parse(long).bundle.entry.slice(0, 15)).toEqual(JSON.parse(short).bundle.entry);
  const assess = compileShape(shape);
  for (const text of [short, addCodings(short, 1).json, long]) {
    expect(assess(JSON.parse(text).bundle).match).not.toBe("neither");
    const { cardRaw } = await encodeLocalMerkle(text, shape.id);
    const decoded = await decodeLocalMerkle(cardRaw);
    expect(diffLex(parseLex(text), parseLex(decoded.text))).toEqual([]);
    expect((qrVersionForBytes(cardRaw.length) ?? Infinity) <= 25).toBe(text !== long);
  }
  expect(() => pressureSeries(0)).toThrow();
});

test("Extra codings preserve original precision and ordering", () => {
  const text = '{"coding":[{"code":"a"}],"valueDecimal":1.2500}';
  expect(addCodings(text, 0).json).toBe(text);
  const { json, changed } = addCodings(text, 2);
  expect(changed).toBe(1);
  expect(json).toContain("1.2500");
  expect(JSON.parse(json).coding[2].code).toBe("a");
});
