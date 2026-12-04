// The fit page's completeness sentences: a Bundle whose reading leaves resources out must never be
// described as "nothing was lost", whatever the card's reduced flag says.
import { expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-year/to-bundle.ts";
import { lift, REASONS } from "../../codecs/cycle-year/lift/lift.ts";
import { REASON_TEXT } from "../../site/shared/reasons.ts";
import { completeness, liftLoss, notCarriedText } from "./carried.ts";

const reasonText = (r: string) => REASON_TEXT[r] ?? REASONS[r]?.text ?? r;

/** The minimal sample with an Immunization added: a kind of resource the model has no place for. */
function bundleWithExtra() {
  const b = JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === "minimal")!.model)));
  const patient = b.entry.find((e: any) => e.resource.resourceType === "Patient");
  const subject = patient ? { reference: patient.fullUrl } : undefined;
  b.entry.push({ fullUrl: "urn:uuid:7d0c1c55-3f5e-4e2a-9d1b-0c6f2b8a9e01", resource: { resourceType: "Immunization", status: "completed", vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "141", display: "Influenza, seasonal, injectable" }] }, ...(subject ? { patient: subject } : {}), occurrenceDateTime: "2026-01-10" } });
  return b;
}

test("a resource left out at reading is named, and the card is never said to have lost nothing", () => {
  const r = lift(bundleWithExtra(), {});
  expect(r.ok).toBe(true);
  const loss = liftLoss(r.report);
  expect(loss.excluded.some((x) => x.resourceType === "Immunization")).toBe(true);
  for (const reduced of [false, true]) {
    const c = completeness(loss, reduced, false, reasonText);
    const all = [notCarriedText(c.notCarried), c.changed, c.flag].join(" ");
    expect(all).not.toContain("nothing was lost");
    expect(notCarriedText(c.notCarried)).toContain("Immunization");
    expect(notCarriedText(c.notCarried)).toContain("will not know");
  }
});

test("an untouched sample carried exactly may say that nothing was lost", () => {
  const b = JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === "minimal")!.model)));
  const r = lift(b, {});
  const loss = liftLoss(r.report);
  if (loss.excluded.length || loss.changed.length || loss.bundle) return; // the sample itself is not carried exactly: nothing to check
  const c = completeness(loss, !!r.model!.reduced, false, reasonText);
  expect(c.notCarried).toBeNull();
  expect(c.flag).toContain("nothing was lost");
});

test("reading that loses anything marks the card reduced, and the sentence gives that reason, apart from reduction steps", () => {
  const r = lift(bundleWithExtra(), {});
  expect(r.report.loses).toBe(true);
  expect(r.model!.reduced).toBe(true);
  const c = completeness(liftLoss(r.report), true, false, reasonText);
  expect(c.flag).toMatch(/^The card is marked as reduced, because reading the Bundle left out or changed the items above:/);
  const both = completeness(liftLoss(r.report), true, true, reasonText);
  expect(both.flag).toContain("and the plan's reduction steps removed or coarsened data");
});
