import { expect, test } from "bun:test";
import { qrBoundary, groupCosts } from "./explain.ts";
import { qrVersionForBytes, VIEWER, SCHEME } from "../../../src/transport.ts";
import type { MerkleBreakdown } from "../../../src/merkle-wasm.ts";
test("boundary counts include the complete viewer prefix and QR level L", () => {
  for (const prefix of [VIEWER + SCHEME, "https://a.test/another/very-long/path/#" + SCHEME]) {
    for (const n of [78, 127, 566, 1020, 1260, 2155, 2910]) {
      const { current, target, save, remaining } = qrBoundary(n, prefix);
      expect(qrVersionForBytes(n - save, { prefix })).toBe(target);
      expect(qrVersionForBytes(n - save + 1, { prefix })).toBe(current);
      if (current) {
        expect(qrVersionForBytes(n + remaining, { prefix })).toBe(current);
        expect(qrVersionForBytes(n + remaining + 1, { prefix })).not.toBe(current);
      }
    }
  }
});
test("cost groups are alternative views of exclusive stream bits", () => {
  const data = {
    costs: [
      { path: "Patient", kind: "text", bits: 1.25 },
      { path: "Patient", kind: "structure", bits: 2.5 },
      { path: "Observation", kind: "structure", bits: 4.75 },
      { path: "SH2", kind: "framing and rounding", bits: -0.5 },
    ],
  } as MerkleBreakdown;
  expect(groupCosts(data, "kind").groups[0]).toEqual(["structure", 7.25]);
  expect(groupCosts(data, "path").groups[1]).toEqual(["Patient", 3.75]);
  for (const view of ["kind", "path"] as const) expect(groupCosts(data, view).total).toBe(8);
});
