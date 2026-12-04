// What the card says about the record's completeness, in words: what reading the Bundle left out or
// changed (lift's report), and what the card's one flag, reduced (Bundle tag SUBSETTED), tells a
// receiver. The lifter marks the card reduced whenever reading loses anything (report.loses; LIFT.md
// "When the lifted card is reduced"), and the planner whenever a step of loss class 1 or more is
// taken; the sentences say which of the two applies. No DOM.

import type { LiftReport, ResourceReport } from "../../codecs/cycle-year/lift/lift.ts";

const num = new Intl.NumberFormat("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${num.format(n)} ${n === 1 ? one : many}`;

/**
 * What the reading of the Bundle lost (lift's own judgement, note.loss): resources left out,
 * resources carried with a change that loses something, and Bundle-level details dropped. `loses`
 * is report.loses: when true, the lifted model is marked reduced.
 */
export interface LiftLoss { excluded: ResourceReport[]; changed: ResourceReport[]; bundle: number; loses: boolean }
export function liftLoss(r: LiftReport): LiftLoss {
  return {
    excluded: r.resources.filter((x) => x.outcome === "excluded" && x.loss !== false),
    changed: r.resources.filter((x) => x.outcome === "changed" && x.loss),
    bundle: r.losing?.bundle ?? r.bundle.length,
    loses: r.loses ?? true,
  };
}
export const lostNothing = (l: LiftLoss) => !l.loses && !l.excluded.length && !l.changed.length && !l.bundle;

/** One resource in a sentence: its type, what it is about and its date, then why it was left out. */
export function resourceLine(x: ResourceReport, reasonText: (r: string) => string): string {
  const c = x.code;
  const about = c ? c.display ?? c.text ?? c.code ?? "" : "";
  const why = [...new Set(x.notes.map((n) => n.reason))].map(reasonText).join("; ");
  return `${x.resourceType}${about ? ` “${about}”` : ""}${x.date ? `, ${x.date}` : ""}${why ? `: ${why.charAt(0).toLowerCase()}${why.slice(1)}` : ""}`;
}
export interface NotCarried { lead: string; items: string[]; tail: string }
export const notCarriedText = (n: NotCarried | null) => (n ? `${n.lead} ${n.items.join("; ")}. ${n.tail}` : "");

/**
 * The sentences about completeness under the card. `reduced` is the card's flag; `stepsLossy` says
 * whether a reduction step that loses anything was taken. Never says "nothing was lost" unless the
 * reading carried every resource exactly and no lossy step was taken.
 */
export function completeness(loss: LiftLoss, reduced: boolean, stepsLossy: boolean, reasonText: (r: string) => string, max = 8): { notCarried: NotCarried | null; changed: string | null; flag: string } {
  const ex = loss.excluded;
  const notCarried = ex.length
    ? {
      lead: `Not on the card: ${plural(ex.length, "resource")} of the Bundle ${ex.length === 1 ? "was" : "were"} left out when it was read:`,
      items: [...ex.slice(0, max).map((x) => resourceLine(x, reasonText)), ...(ex.length > max ? [`and ${num.format(ex.length - max)} more, all listed in section 2`] : [])],
      tail: `The card does not mention ${ex.length === 1 ? "it" : "them"}, so a receiver of the card will not know ${ex.length === 1 ? "it" : "they"} existed.`,
    }
    : null;
  const changed = loss.changed.length || loss.bundle
    ? `${loss.changed.length ? `${plural(loss.changed.length, "resource")} ${loss.changed.length === 1 ? "was" : "were"} carried with a change` : ""}${loss.changed.length && loss.bundle ? ", and " : ""}${loss.bundle ? `${plural(loss.bundle, "detail")} of the Bundle itself ${loss.bundle === 1 ? "was" : "were"} dropped` : ""} when it was read (section 2 says which and how). A receiver sees only the changed form and is not told what changed.`
    : null;
  let flag: string;
  const why = [loss.loses ? "reading the Bundle left out or changed the items above" : "", stepsLossy ? "the plan's reduction steps removed or coarsened data" : ""].filter(Boolean);
  if (reduced) flag = `The card is marked as reduced${why.length ? `, because ${why.join(", and ")}` : ""}: a receiver's viewer says the record was reduced to fit, that values may be coarser than logged and that some tracked series may be absent. It does not say what was removed or changed.`;
  else if (lostNothing(loss) && !stepsLossy) flag = "The card is not marked as reduced, and nothing was lost: every resource was carried as it was and no reduction step was taken.";
  else flag = `The card is not marked as reduced, so a receiver's viewer will not say that anything is missing.`;
  return { notCarried, changed, flag };
}
