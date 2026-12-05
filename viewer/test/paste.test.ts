/**
 * The paste path (src/paste.ts): a pasted Bundle is read by the lifter, and the page draws only the
 * Bundle the codec writes for the result. A Bundle carried exactly is drawn at once; any other shows
 * the lift report first, and nothing from it is drawn until the reader continues.
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-log/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-log/to-bundle.ts";
import { load } from "../../codecs/cycle-log/codec-host.ts";
import { lift } from "../../codecs/cycle-log/lift/lift.ts";
import { VARIANTS } from "../../codecs/cycle-log/lift/variants.ts";
import { blockedGroups } from "../../site/shared/lift-report.ts";
import { hasGuideCodes, reportPage, written } from "../src/paste.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { renderRecord } from "../src/render.ts";

const GUIDE = "https://cycle.fhir.me/CodeSystem/cycle";
/** A Bundle like one a person might paste: guide-coded bleeding, a temperature with a time, a blood pressure
 *  panel, a Condition with text only, a retracted bleeding entry and an Immunization. */
export const MY_BUNDLE = {
  resourceType: "Bundle", type: "collection", entry: [
    { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1", birthDate: "1990-05-01" } },
    ...["2026-03-02", "2026-03-03", "2026-03-30"].map((d) => ({ resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: GUIDE, code: "menstrual-bleeding" }] }, subject: { reference: "urn:uuid:p1" }, effectiveDateTime: d, valueBoolean: true } })),
    { resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: "http://loinc.org", code: "8310-5", display: "Body temperature" }] }, subject: { reference: "urn:uuid:p1" }, effectiveDateTime: "2026-03-05T06:30:00Z", valueQuantity: { value: 36.45, unit: "Cel", system: "http://unitsofmeasure.org", code: "Cel" } } },
    { resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] }, subject: { reference: "urn:uuid:p1" }, effectiveDateTime: "2026-03-06", component: [{ code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 128, unit: "mm[Hg]" } }, { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 82, unit: "mm[Hg]" } }] } },
    { resource: { resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] }, code: { text: "Migraine" }, subject: { reference: "urn:uuid:p1" } } },
    { resource: { resourceType: "Observation", status: "entered-in-error", code: { coding: [{ system: GUIDE, code: "menstrual-bleeding" }] }, subject: { reference: "urn:uuid:p1" }, effectiveDateTime: "2026-03-10", valueBoolean: true } },
    { resource: { resourceType: "Immunization", status: "completed", vaccineCode: { text: "flu" }, patient: { reference: "urn:uuid:p1" }, occurrenceDateTime: "2026-02-01" } },
  ],
};

const mod = await load();
const strip = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("a Bundle carried exactly", () => {
  const b = JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === "copper-iud")!.model)));
  test("is drawn at once, from the codec's Bundle, not marked reduced", async () => {
    const r = lift(b, { strict: true });
    expect(r.ok).toBe(true);
    expect(hasGuideCodes(b)).toBe(false);
    const w = await written(mod, r, true);
    expect(w.info).toMatchObject({ exact: true, changed: 0, excluded: 0 });
    expect(w.text).toBe(stringify(b)); // the codec writes the same Bundle back
    const vm = transformBundle(w.bundle);
    expect(vm.reduced).toBe(false);
    const html = renderRecord(vm, analyse(vm), "pasted", { origin: "pasted", pasted: w.info }).html;
    expect(strip(html)).toContain("Read from a pasted Bundle: all");
    expect(html).not.toContain("reduced-note");
  });
});

describe("a Bundle written differently, with nothing lost", () => {
  test("is drawn at once, not marked reduced, with a one-line note that opens to the spelling differences", async () => {
    const b = VARIANTS.find((v) => v.name === "Patient contained in every fact")!.make(JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === "copper-iud")!.model))), 1)!;
    const r = lift(b, {});
    expect(r.ok && !r.report.loses).toBe(true);
    expect(lift(b, { strict: true }).ok).toBe(false);
    const w = await written(mod, r, true);
    expect(w.info.spelling).toBeGreaterThan(0);
    const vm = transformBundle(w.bundle);
    expect(vm.reduced).toBe(false);
    const html = renderRecord(vm, analyse(vm), "pasted", { origin: "pasted", pasted: w.info }).html;
    expect(strip(html)).toMatch(/Read from a pasted Bundle with \d+ differences in how it is written; nothing was lost/);
    expect(html).toContain('<details class="meta pasted-spelling" id="pasted-line">');
    expect(html).toContain("Carried, written differently (nothing lost)");
  });
});

describe("a Bundle that is not carried exactly", () => {
  test("is refused strictly; its report names the retracted entry as blocking and draws nothing", () => {
    expect(lift(MY_BUNDLE, { strict: true }).ok).toBe(false);
    expect(hasGuideCodes(MY_BUNDLE)).toBe(true);
    const r = lift(MY_BUNDLE, {});
    expect(r.ok).toBe(false);
    expect(blockedGroups(r.report)).toEqual(["retracted"]);
    const page = reportPage(r, blockedGroups(r.report), new Set(), { offered: true, on: false });
    const t = strip(page);
    expect(page).toContain('data-allow="retracted"');
    expect(page).not.toMatch(/data-allow="retracted" checked/); // off by default
    expect(page).toMatch(/id="paste-continue" disabled/);
    expect(t).toContain("This Bundle uses codes from the Period Tracking guide; read them as this project's bleeding, flow and symptom codes");
    expect(page).not.toMatch(/id="guide" checked/);
    expect(page).toContain('data-fit-open');
    // nothing of the record: no summary, no grid, no name or birth date
    expect(page).not.toContain('id="summary"');
    expect(t).not.toContain("1990");
  });

  test("allowing the group lists what is left out (the Immunization and the retracted Observation), carries the text-only Condition, and Continue gives a reduced record", async () => {
    const r = lift(MY_BUNDLE, { allow: ["retracted"] });
    expect(r.ok).toBe(true);
    const page = reportPage(r, ["retracted"], new Set(["retracted"]), { offered: true, on: false });
    expect(page).not.toMatch(/id="paste-continue" disabled/);
    const left = r.report.resources.filter((x) => x.outcome === "excluded").map((x) => x.resourceType);
    expect(left).toEqual(expect.arrayContaining(["Immunization", "Observation"]));
    expect(left).not.toContain("Condition"); // text-only CodeableConcept ("Migraine") is now carried
    expect(strip(page)).toContain("Not carried (the card is marked reduced)");
    expect(strip(page)).toContain("Nearly any Bundle not written by this project's decoder shows differences here");
    const w = await written(mod, r, false);
    expect(w.info).toMatchObject({ exact: false, resources: 9 });
    expect(w.info.excluded).toBeGreaterThanOrEqual(2);
    const vm = transformBundle(w.bundle);
    expect(vm.reduced).toBe(true);
    expect(vm.conditions.some((c) => c.label === "Migraine")).toBe(true);
    const html = renderRecord(vm, analyse(vm), "pasted", { origin: "pasted", pasted: w.info }).html;
    expect(html).toContain('id="reduced-note"');
    expect(strip(html)).toMatch(/This record came from a pasted Bundle that holds more than a card can: of its 9 resources, \d+ carried as written, \d+ written differently \(nothing lost\) and \d+ not carried in full/);
    expect(html).toContain('href="../codecs/cycle-log/fit/#from=pasted"');
    // the retracted Mar 10 entry is not a bleeding day
    expect(vm.days[vm.index("2026-03-10")]?.bleeding ?? null).toBe(null);
  });

  test("with the guide option, the guide's bleeding codes are read as the project's own", async () => {
    const r = lift(MY_BUNDLE, { allow: ["retracted"], guideCodes: true });
    expect(r.report.byReason["guide-code"]).toBeGreaterThan(0);
    const vm = transformBundle((await written(mod, r, false)).bundle);
    expect(vm.days[vm.index("2026-03-02")].bleeding).toBe(true);
  });
});
