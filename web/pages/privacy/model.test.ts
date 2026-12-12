import { test, expect } from "bun:test";
import { estimates } from "./model.ts";

test("Ten thousand cards, one hundred digest changes", () => {
  const rows = estimates(10_000, 100);
  expect(rows[0][1]).toBe("323.36 kB");
  expect(rows[1][1]).toBe("6.59 kB");
  expect(rows[2]).toEqual(["Full JSON list", "898.03 kB", "10,000", "0%"]);
  expect(rows[3]).toEqual(["2 hex digits", "8.28 kB", "40.06", "<0.01%"]);
  expect(rows[4]).toEqual(["4 hex digits", "4.8 kB", "1.15", "85.85%"]);
});

test("A list containing only one card reveals it even when requested whole", () => {
  expect(estimates(1, 0).slice(2).every(row => row[3] === "100%")).toBe(true);
  expect(estimates(1_000_000, 0)[4][3]).toBe("<0.01%");
});
