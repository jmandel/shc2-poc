// The rule table without the page: the default rows are the planner's plan (the same card), the rules are only the
// lifter's approved options, and order matters only where it should.
import { expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { normalize } from "../../codecs/cycle-year/model.ts";
import { apply, moduleEncoder, plan } from "../../codecs/cycle-year/lift/plan.ts";
import { allowed } from "../../codecs/cycle-year/lift/steps.ts";
import { load } from "../../codecs/cycle-year/codec-host.ts";
import { catalog, effectPhrase, planRows, stepsOf, type RowState } from "./rules.ts";

const mod = await load();
const model = (n: string) => normalize(SAMPLES.find((s) => s.name === n)!.model);

for (const name of ["power-tracker", "bp-twice-daily", "timestamped"]) {
  test(`${name}: the planner's plan as rows makes the planner's card, and every rule is an allowed option`, async () => {
    const m = model(name);
    const rules = catalog(m);
    for (const r of rules) for (const u of r.rungs) for (const s of u.steps) expect(allowed(s), `${r.key} ${JSON.stringify(s)}`).toBe(true);
    const r = await plan(m, { version: 22, level: "L", form: "viewer" }, {}, { codec: moduleEncoder(mod) });
    const pr = planRows(r.plan as any, rules, m);
    const map = new Map([...rules, ...pr.extra].map((x) => [x.key, x]));
    expect(JSON.stringify(apply(m, stepsOf(pr.rows, map)))).toBe(JSON.stringify(r.model));
  }, 120000);
}

test("two omissions in either order make the same card; rounding times after every time was dropped changes nothing", () => {
  const m = model("bp-twice-daily");
  const map = new Map(catalog(m).map((x) => [x.key, x]));
  const a: RowState[] = [{ key: "omit:source", rung: "", on: true }, { key: "omit:symptoms", rung: "", on: true }];
  expect(JSON.stringify(apply(m, stepsOf(a, map)))).toBe(JSON.stringify(apply(m, stepsOf([...a].reverse(), map))));
  const dropped = apply(m, stepsOf([{ key: "times", rung: "drop", on: true }], map));
  const then = apply(m, stepsOf([{ key: "times", rung: "drop", on: true }, { key: "times:medications", rung: "5", on: true }], map));
  expect(JSON.stringify(then)).toBe(JSON.stringify(dropped));
  expect(effectPhrase(m, dropped)).toMatch(/^[\d,]+ times$/);
});
