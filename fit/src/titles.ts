// A reduction step's title in words: what it loses, with series and components called by their
// names instead of their codes. The planner's own sentence (step.lost, lift/steps.ts) is the source;
// only the codes and code-like units in it are replaced. The step's id, such as grid(sleep, 30),
// stays beside it as the exact reference. No DOM.

import { codingToKey, type CycleLog } from "../../codecs/cycle-log/model.ts";
import { unitLabel } from "../../viewer/src/vocab.ts";
import { customName, partName } from "./compare.ts";

export interface TitledStep { kind: string; scope: string; component?: string; param?: number | string; lost: string }

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function stepTitle(s: TitledStep, m: CycleLog | null | undefined): string {
  let t = s.lost;
  if (m && s.kind === "omit" && !s.component) return `${partName(m, s.scope)}, the whole series`.replace(/^Source app, the whole series$/, "The source app (the app that exported the record)");
  if (s.kind === "times") {
    // "Times of day to the nearest 5 minutes", "Times of day of mood to the minute", "Times of day of pain dropped; …"
    const of = s.scope === "all" ? "" : s.scope === "events" ? " of answers and procedures" : m ? ` of ${lower(partName(m, s.scope))}` : ` of ${s.scope}`;
    const how = s.param === "drop" ? " dropped; each fact keeps its day" : Number(s.param) === 1 ? " to the minute" : ` to the nearest ${s.param} minutes`;
    return `Times of day${of}${how}`;
  }
  if (s.kind === "grid") {
    // "Basal temperature to the nearest 0.1 °C", "Sleep to the nearest 5 minutes": the rung as the planner states it
    const rung = /\bto ([\d.]+ ?[^\s(]+)/.exec(t)?.[1];
    const name = m ? partName(m, s.scope).replace(/ \((vital sign|app series)\)$/, "") : s.scope;
    if (rung) return `${name} to the nearest ${rung.replace(/^(\d+) (min|minutes?)$/, "$1 minutes").replace(/^1 minutes$/, "minute")}`;
  }
  if (m && s.scope.startsWith("custom:")) {
    const code = s.scope.slice(7);
    const series = customName(m, code);
    const c: any = (m.custom ?? []).find((x) => codingToKey(x.code) === code);
    if (s.component) {
      const k = c?.components?.find((x: any) => codingToKey(x.code) === s.component);
      t = t.replace(`component ${s.component} of every ${code} reading`, `the ${lower(customName(m, s.component))} of every ${lower(series)} reading`)
        .replace(`component ${s.component} of ${code}`, `${lower(customName(m, s.component))} of ${lower(series)}`);
      if (k?.unit) t = t.replaceAll(` ${k.unit}`, ` ${unitLabel(k.unit)}`);
    }
    t = t.replace(`custom series ${code}`, `${partName(m, s.scope)}`).replace(`of custom series ${code}`, `of ${partName(m, s.scope)}`);
    if (c?.unit) t = t.replaceAll(` ${c.unit}`, ` ${unitLabel(c.unit)}`);
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}
