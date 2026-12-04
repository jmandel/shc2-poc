/**
 * meaning.ts sets aside the same entries as the cycle-year lifter's blocking groups, and a pasted
 * Bundle with a retracted entry never shows that entry as a fact.
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-year/to-bundle.ts";
import { lift, REASONS } from "../../codecs/cycle-year/lift/lift.ts";
import { VARIANTS } from "../../codecs/cycle-year/lift/variants.ts";
import { setAsideSummary, sortByMeaning } from "../src/meaning.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { renderRecord } from "../src/render.ts";

const bundleOf = (name: string) => JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === name)!.model)));
/**
 * The two tiers (meaning.ts). Everything the lifter refuses for meaning (a note whose reason has a
 * blocking group) is either set aside by the viewer, or shown with a qualifier the viewer
 * understands, from this named list; never shown as a plain fact. The viewer sets aside nothing the
 * lifter would keep.
 */
const NAME_USES_SHOWN = ["usual", "official", "nickname"];
function shownWithQualifier(reason: string, r: any, path: string): boolean {
  switch (reason) {
    case "status-amended": return true; // an amended or corrected value is the current value
    case "condition-status-modifier": case "verification-status": case "unconfirmed": return r.resourceType === "Condition"; // status shown in words
    case "patient-modifier": return r.resourceType === "Patient"; // a caution in the header
    case "name-use": { const i = /name\[(\d+)\]/.exec(path)?.[1]; return NAME_USES_SHOWN.includes(r.name?.[i == null ? 0 : +i]?.use); }
    case "status-not-final": return r.resourceType === "MedicationStatement" && r.status === "active"; // listed with its status, not as taken
    default: return false;
  }
}
function tiers(b: any): { unexplained: string[]; extra: number[] } {
  const r = lift(b, { allow: "all" });
  const aside = new Set(sortByMeaning(b).setAside.map((s) => s.index));
  const unexplained: string[] = [], blocked = new Set<number>();
  for (const x of r.report.resources) {
    if (x.at.includes(".")) continue;
    const notes = x.notes.filter((n) => REASONS[n.reason]?.group);
    if (!notes.length) continue;
    blocked.add(+x.at);
    if (aside.has(+x.at)) continue;
    const res = b.entry[+x.at].resource;
    for (const n of notes) if (!shownWithQualifier(n.reason, res, n.path)) unexplained.push(`entry ${x.at} ${res.resourceType}: ${n.reason} ${n.path}`);
  }
  return { unexplained, extra: [...aside].filter((i) => !blocked.has(i)) };
}

describe("everything the lifter refuses for meaning is set aside or shown with a qualifier, never as a plain fact", () => {
  test("no sample has anything set aside", () => {
    for (const s of SAMPLES) {
      const m = sortByMeaning(bundleOf(s.name));
      expect(m.setAside).toEqual([]);
      expect(m.cautions).toEqual([]);
    }
  });
  for (const v of VARIANTS) {
    test(`variant "${v.name}"`, () => {
      for (const [k, name] of ["copper-iud", "minimal", "vitals-follow-up"].entries()) {
        const b = v.make(bundleOf(name), 7 + k);
        if (!b) continue;
        expect(tiers(b)).toEqual({ unexplained: [], extra: [] });
      }
    });
  }
});

/* A Bundle like one a person might paste: a retracted bleeding entry, a preliminary flow entry,
   a procedure not done, a refuted Condition and a fact about someone else. */
const CYC = "https://cycle.fhir.me/CodeSystem/cycle";
const pasted = () => {
  const subject = { reference: "urn:uuid:p" };
  const bleed = (date: string, v: boolean, status = "final") => ({ resourceType: "Observation", status, subject, code: { coding: [{ system: CYC, code: "menstrual-bleeding" }] }, effectiveDateTime: date, valueBoolean: v });
  const entry = [
    { fullUrl: "urn:uuid:p", resource: { resourceType: "Patient", name: [{ text: "Pat Example" }] } },
    ...["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-29", "2026-03-30", "2026-03-31"].map((d) => ({ resource: bleed(d, true) })),
    { resource: bleed("2026-03-10", true, "entered-in-error") },
    { resource: bleed("2026-03-12", true, "preliminary") },
    { resource: { resourceType: "Procedure", status: "not-done", subject, code: { coding: [{ system: "http://snomed.info/sct", code: "65200003", display: "Insertion of intrauterine contraceptive device" }] }, performedDateTime: "2026-03-15" } },
    { resource: { resourceType: "Condition", subject, code: { coding: [{ system: "http://snomed.info/sct", code: "237055002", display: "Polycystic ovary syndrome" }] }, verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "refuted" }] } } },
    { resource: { ...bleed("2026-03-20", true), subject: { reference: "Patient/someone-else" } } },
  ];
  return { resourceType: "Bundle", type: "collection", entry };
};

describe("a pasted Bundle", () => {
  test("retracted, not-final, not-done, refuted and other-subject entries are set aside and counted by reason", () => {
    const m = sortByMeaning(pasted());
    expect(m.setAside.map((s) => s.groups[0])).toEqual(["retracted", "not-final", "negated", "retracted", "other-subject"]);
    expect(setAsideSummary(m.setAside)).toBe("5 entries not shown: 2 retracted, 1 not final, 1 not done, 1 about someone else");
    expect(tiers(pasted())).toEqual({ unexplained: [], extra: [] });
  });
  test("none of them is drawn as a fact: no bleeding on Mar 10, 12 or 20, no IUD, no PCOS", () => {
    const m = sortByMeaning(pasted());
    const vm = transformBundle(m.bundle);
    const a = analyse(vm);
    for (const d of ["2026-03-10", "2026-03-12", "2026-03-20"]) expect(vm.days[vm.index(d)]?.bleeding ?? null).toBeNull();
    expect(a.spotting).toEqual([]);
    expect(vm.procedures).toEqual([]);
    expect(vm.conditions).toEqual([]);
    const html = renderRecord(vm, a, "pasted", { setAside: m.setAside, cautions: m.cautions, origin: "pasted" }).html;
    expect(html).toContain("5 entries not shown: 2 retracted, 1 not final, 1 not done, 1 about someone else");
    expect(html.indexOf("set-aside")).toBeLessThan(html.indexOf('id="summary"'));
    expect(html).not.toMatch(/spotting episode/);
  });
  test("a Patient marked deceased is stated in the header; an unconfirmed Condition is shown as unconfirmed", () => {
    const b = pasted();
    (b.entry[0].resource as any).deceasedBoolean = true;
    b.entry.push({ resource: { resourceType: "Condition", subject: { reference: "urn:uuid:p" }, code: { coding: [{ system: "http://snomed.info/sct", code: "95315005", display: "Uterine leiomyoma" }] }, verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "provisional" }] } } as any });
    const m = sortByMeaning(b);
    expect(m.cautions.join(" ")).toMatch(/marked deceased/);
    const vm = transformBundle(m.bundle);
    const html = renderRecord(vm, analyse(vm), "pasted", { setAside: m.setAside, cautions: m.cautions, origin: "pasted" }).html;
    expect(html).toMatch(/marked deceased/);
    expect(html).toMatch(/provisional, not confirmed/);
  });
  test("a name marked old is not shown as the person's name; a Device with a status is set aside, so no source app is claimed", () => {
    const b = pasted();
    (b.entry[0].resource as any).name = [{ use: "old", text: "Former Name" }, { use: "official", text: "Current Name" }];
    b.entry.push({ fullUrl: "urn:uuid:d", resource: { resourceType: "Device", status: "inactive", deviceName: [{ name: "Some App", type: "user-friendly-name" }] } } as any);
    const m = sortByMeaning(b);
    expect(m.setAside.some((x) => x.resourceType === "Device" && x.groups[0] === "status-unread")).toBe(true);
    const vm = transformBundle(m.bundle);
    expect(vm.patient.name).toBe("Current Name");
    expect(vm.source).toBeNull();
  });
});

test("a blood pressure reading without the vital-signs category is still a vital sign (classified by code)", () => {
  const b = pasted();
  b.entry.push({ resource: { resourceType: "Observation", status: "final", subject: { reference: "urn:uuid:p" }, code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] }, effectiveDateTime: "2026-03-06",
    component: [{ code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 128, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" } }, { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 82, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" } }] } } as any);
  const vm = transformBundle(sortByMeaning(b).bundle);
  const bp = vm.otherSeries.find((s) => s.key === "http://loinc.org|85354-9")!;
  expect(bp.vital).toBe(true);
  expect(bp.values[0].text).toBe("128/82 mmHg");
});
