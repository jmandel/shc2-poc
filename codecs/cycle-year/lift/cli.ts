/**
 * cli.ts — lift a FHIR Bundle (or take a cycle-year model) and plan it into a QR size.
 *
 *   bun codecs/cycle-year/lift/cli.ts <bundle.json | model.json> [options]
 *
 *   --target v22-L | 22-M | 950   QR version and level, or a card byte budget (default v22-L)
 *   --viewer                      the QR carries the viewer link (default: bare shc2:/)
 *   --strict                      refuse if the lift would change or leave out anything
 *   --allow all | g1,g2           blocking reason groups that may be left out (lift.ts ALLOW_GROUPS)
 *   --guide-codes                 read the Period Tracking guide's eight codes as the project's own (reported)
 *   --pin a,b  --forbid x,3  --priority a,b,custom:<code>  --max-class N  --prefer-window  --exhaustive
 *   --steps '<json array of {kind, scope, param}>'   execute this plan as given
 *   --out <file>                  write the reduced model JSON
 *   --no-frontier                 stop at the target (faster; no frontier table)
 *
 * Prints the lift report, the plan explanation and the frontier.
 */
import { validate, type CycleYear } from "../model.ts";
import { formatReport, lift, type AllowGroup } from "./lift.ts";
import { explain, parseTarget, plan, type PlanHints } from "./plan.ts";
import type { LossClass } from "./steps.ts";

const args = Bun.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const list = (name: string) => opt(name)?.split(",").map((s) => s.trim()).filter(Boolean);
const file = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && !["--viewer", "--strict", "--prefer-window", "--exhaustive", "--no-frontier", "--guide-codes"].includes(args[i - 1])));
if (!file) {
  console.error("usage: bun codecs/cycle-year/lift/cli.ts <bundle.json | model.json> [--target v22-L] [--viewer] [--strict] [--allow all|groups] [--out model.json]");
  process.exit(2);
}
const input = JSON.parse(await Bun.file(file).text());

let model: CycleYear;
if (input?.resourceType) {
  const allowArg = opt("--allow");
  const r = lift(input, {
    strict: flag("--strict"),
    allow: allowArg === "all" ? "all" : (allowArg?.split(",") as AllowGroup[] | undefined),
    guideCodes: flag("--guide-codes"),
  });
  console.log("## Lift\n");
  console.log(formatReport(r));
  if (!r.ok) process.exit(1);
  model = r.model!;
} else {
  const errs = validate(input).filter((p) => p.level === "error");
  if (errs.length) { console.error(errs.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("\n")); process.exit(1); }
  model = input;
}

const hints: PlanHints = {
  pin: list("--pin"),
  forbid: list("--forbid")?.map((x) => (/^\d$/.test(x) ? Number(x) : x)),
  priority: list("--priority"),
  maxLossClass: opt("--max-class") != null ? (Number(opt("--max-class")) as LossClass) : undefined,
  preferWindowOverSeries: flag("--prefer-window"),
  frontier: !flag("--no-frontier"),
  steps: opt("--steps") ? JSON.parse(opt("--steps")!) : undefined,
};
const target = parseTarget(opt("--target") ?? "v22-L", flag("--viewer") ? "viewer" : "bare");
const r = await plan(model, target, hints, { exhaustive: flag("--exhaustive"), compact: true });
console.log("\n## Plan\n");
console.log(explain(r, { frontier: !flag("--no-frontier") }));
console.log(`\nreplay: --steps '${JSON.stringify(r.plan.map(({ kind, scope, component, param }) => ({ kind, scope, ...(component ? { component } : {}), ...(param != null ? { param } : {}) })))}'`);
console.log(`(${r.stats.encodes} encodes, ${r.stats.cacheHits} cached, ${Math.round(r.stats.ms)} ms)`);
const out = opt("--out");
if (out) { await Bun.write(out, JSON.stringify(r.model, null, 1)); console.log(`wrote ${out}`); }
process.exit(r.met ? 0 : 3);
