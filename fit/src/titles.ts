// A reduction step's title in words: what it loses, with series and components called by their
// names instead of their codes. The planner's own sentence (step.lost, lift/steps.ts) is the source;
// only the codes and code-like units in it are replaced. The step's id, such as grid(sleep, 30),
// stays beside it as the exact reference. No DOM.

import type { CycleYear } from "../../codecs/cycle-year/model.ts";
import { unitLabel } from "../../viewer/src/vocab.ts";
import { customName, partName } from "./compare.ts";

export interface TitledStep { kind: string; scope: string; component?: string; param?: number | string; lost: string }

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function stepTitle(s: TitledStep, m: CycleYear | null | undefined): string {
  let t = s.lost;
  if (m && s.kind === "omit" && !s.component) return `${partName(m, s.scope)}, the whole series`.replace(/^Source app, the whole series$/, "The source app (the app that exported the record)");
  if (s.kind === "times") {
    // "the times of bbt …" / "the times of custom series <code> …": the series by its name
    if (m && s.scope !== "all" && s.scope !== "events") {
      const was = s.scope.startsWith("custom:") ? `custom series ${s.scope.slice(7)}` : s.scope;
      t = t.replace(`the times of ${was}`, `the times of ${lower(partName(m, s.scope))}`);
    }
    t = t.replace(/^the times of /, "Times of day of ").replace(/^every time of day on the card/, "Every time of day on the card")
      .replace(/: the facts keep their day$/, " dropped; each fact keeps its day").replace(/ to the nearest /, " rounded to the nearest ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  if (m && s.scope.startsWith("custom:")) {
    const code = s.scope.slice(7);
    const series = customName(m, code);
    const c: any = (m.custom ?? []).find((x) => x.code === code);
    if (s.component) {
      const k = c?.components?.find((x: any) => x.code === s.component);
      t = t.replace(`component ${s.component} of every ${code} reading`, `the ${lower(customName(m, s.component))} of every ${lower(series)} reading`)
        .replace(`component ${s.component} of ${code}`, `${lower(customName(m, s.component))} of ${lower(series)}`);
      if (k?.unit) t = t.replaceAll(` ${k.unit}`, ` ${unitLabel(k.unit)}`);
    }
    t = t.replace(`custom series ${code}`, `${partName(m, s.scope)}`).replace(`of custom series ${code}`, `of ${partName(m, s.scope)}`);
    if (c?.unit) t = t.replaceAll(` ${c.unit}`, ` ${unitLabel(c.unit)}`);
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}
