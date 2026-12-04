// Before and after: every step taken shows on its row, and values are described as they can be read.
import { expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { apply } from "../../codecs/cycle-year/lift/plan.ts";
import { compare, resolutionText } from "./compare.ts";

test("a single reading is given as its value, not as a resolution", () => {
  expect(resolutionText([128], 0, "mmHg")).toBe("one value: 128 mmHg");
  expect(resolutionText([120, 125, 130], 0, "mmHg")).toBe("to 5 mmHg");
  expect(resolutionText([128, 136], 0, "mmHg")).toBe("to 1 mmHg");
  expect(resolutionText([3650, 3700], 2, "°C")).toBe("to 0.5 °C");
});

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
