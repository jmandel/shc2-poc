// Before and after: every step taken shows on its row, and values are described as they can be read.
import { expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { apply } from "../../codecs/cycle-year/lift/plan.ts";
import { compare } from "./compare.ts";

test("flow \"none\" read as \"no bleeding\" marks the Bleeding row, with the step's words", () => {
  const m = SAMPLES.find((s) => s.name === "power-tracker")!.model;
  const step = { kind: "flow-none" as const, scope: "bleeding" };
  const after = apply(m, [step]);
  const rows = compare(m, after, [{ ...step, title: "Flow none entered" }]);
  const b = rows.find((r) => r.part === "bleeding")!;
  expect(b.changed).toBe(true);
  expect(b.by).toEqual(["Flow none entered"]);
  expect(b.before).toContain("entered as flow");
  expect(b.after).not.toContain("entered as flow");
  expect(rows.filter((r) => r.changed).map((r) => r.part)).toEqual(["bleeding"]);
});
