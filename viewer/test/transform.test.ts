/**
 * Bundle -> view model -> derived summary. Runs on the sample Bundles built here from
 * codecs/cycle-year/sample.ts and toBundle (the same Bundles the codec must emit; the
 * build checks that) and on small hand-made Bundles. Needs no build and no codec.
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-year/to-bundle.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { bleedClass, renderRecord } from "../src/render.ts";
import { CYCLE_YEAR_CS } from "../src/vocab.ts";

const cache = new Map<string, string>();
const sample = (name: string) => {
  const s = SAMPLES.find((x) => x.name === name);
  if (!s) throw new Error(`no sample ${name}`);
  if (!cache.has(name)) cache.set(name, stringify(toBundle(s.model)));
  return JSON.parse(cache.get(name)!);
};
const view = (bundle: any) => { const vm = transformBundle(bundle); return { vm, a: analyse(vm) }; };
const lengths = (a: ReturnType<typeof analyse>) =>
  a.cycles.map((c) => (c.length == null ? `open${c.daysSoFar}` : `${c.length}${c.startUncertain ? "?" : ""}${c.suspect ? "!" : ""}`));

/* ---------- a small Bundle builder ---------- */
const SCT = "http://snomed.info/sct", LOINC = "http://loinc.org", CYC = "https://cycle.fhir.me/CodeSystem/cycle", PROP = CYCLE_YEAR_CS;
const cc = (system: string, code: string, display?: string) => ({ coding: [display ? { system, code, display } : { system, code }] });
const obs = (code: any, date: string, value: object) => ({ resourceType: "Observation", status: "final", code, effectiveDateTime: date, ...value });
const bleed = (date: string, v: boolean) => obs(cc(CYC, "menstrual-bleeding"), date, { valueBoolean: v });
const flow = (date: string, f: string) => obs(cc(CYC, "menstrual-flow"), date, { valueCodeableConcept: cc(CYC, `flow-${f}`) });
const window = (start: string, end: string) => ({ resourceType: "Observation", status: "final", code: cc(PROP, "tracking-window"), effectivePeriod: { start, end } });
const bundle = (...resources: any[]) => ({ resourceType: "Bundle", type: "collection", entry: resources.map((resource, i) => ({ fullUrl: `resource:${i}`, resource })) });

describe("sample Bundles", () => {
  test("all fourteen samples are present", () => {
    expect(SAMPLES.map((s) => s.name)).toEqual(["power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "own-vocabulary", "wellness-diary",
      "calendar-only", "smart-cup-hmb", "wearable", "post-ablation", "vitals-follow-up"]);
  });

  // Drift check between this viewer's code table and the cycle-year mapping: built-in-only samples
  // must be read with nothing left over and no inconsistencies.
  for (const name of ["power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "calendar-only", "smart-cup-hmb", "wearable", "post-ablation"]) {
    test(`${name}: every entry is understood`, () => {
      const b = sample(name);
      const { vm } = view(b);
      expect(vm.otherEntries).toEqual([]);
      expect(vm.otherSeries).toEqual([]);
      expect(vm.issues).toEqual([]);
      expect(vm.window.declared).toBe(true);
      for (const [, l] of vm.labels) expect(l.label).not.toMatch(/^Unrecognised code/);
    });
  }

  test("own-vocabulary: custom series and the one out-of-list value are kept, labelled from the Bundle", () => {
    const { vm } = view(sample("own-vocabulary"));
    expect(vm.otherSeries.map((s) => s.label).sort()).toEqual(["Cervix position", "Emotions", "Energy (5-point)", "Headache", "Menstrual cramp"]);
    expect(vm.skinTemp).toEqual({ kind: "deviation", unit: "Cel" });
    expect(new Set(vm.otherEntries.map((e) => e.text))).toEqual(new Set(["Sexual activity: Solo sex / masturbation"]));
    expect(vm.intervals.map((i) => i.label)).toEqual(["Diaphragm or cervical cap"]);
  });

  test("identity: two samples carry a name and birth date, two a birth year only; the others have an identity-free Patient", () => {
    for (const s of SAMPLES) {
      const { vm } = view(sample(s.name));
      expect(vm.patient.present).toBe(true);
      expect(vm.subjectProblems.count).toBe(0);
      const exp = ({ "copper-iud": ["Sam Rivera", "1994-02-09"], "own-vocabulary": ["Jordan Lee Testperson", "1988-11"], "calendar-only": [null, "1995"], "post-ablation": [null, "1984"] } as Record<string, [string | null, string | null]>)[s.name] ?? [null, null];
      expect([vm.patient.name, vm.patient.birthDate]).toEqual(exp);
    }
  });

  test("works without a Patient or subjects, with the same results", () => {
    const b = sample("copper-iud");
    const bare = structuredClone(b);
    bare.entry = bare.entry.filter((e: any) => e.resource.resourceType !== "Patient");
    for (const e of bare.entry) delete e.resource.subject;
    const x = view(b), y = view(bare);
    expect(y.vm.patient.present).toBe(false);
    expect(y.vm.subjectProblems.count).toBe(0);
    expect(lengths(y.a)).toEqual(lengths(x.a));
    expect(y.a.statements.map((s) => s.text)).toEqual(x.a.statements.map((s) => s.text));
  });

  test("facts about someone other than the record's Patient are reported, not silently merged", () => {
    const b = structuredClone(sample("minimal"));
    b.entry[5].resource.subject = { reference: "Patient/someone-else" };
    b.entry[6].resource.subject = { reference: "Patient/someone-else" };
    const { vm, a } = view(b);
    expect(vm.subjectProblems).toEqual({ count: 2, refs: ["Patient/someone-else"] });
    expect(vm.issues.join(" ")).toMatch(/2 entries refer to a subject other than the record's Patient/);
    expect(renderRecord(vm, a, "t").html).toContain("2 entries refer to someone other than this record&#39;s Patient".replace("&#39;", "'"));
    const two = structuredClone(sample("minimal"));
    two.entry.push({ fullUrl: "resource:x", resource: { resourceType: "Patient", name: [{ family: "Other" }] } });
    expect(view(two).vm.patient.count).toBe(2);
  });

  test("samples use the cycle-year CodeSystem URL the viewer reads", () => {
    expect(JSON.stringify(sample("power-tracker"))).toContain(`"${CYCLE_YEAR_CS}"`);
  });
});

describe("cycle detection", () => {
  // Cycle lengths as MODEL.md §6.2 lists them "from the data"; ? = first period touches the window
  // start (not counted), ! = flagged as possibly hiding an unlogged period (not counted).
  const expected: Record<string, string[]> = {
    "power-tracker": ["33", "31", "30", "28", "27", "28", "28", "27", "29", "27", "open58"],
    "copper-iud": ["28?", "30", "28", "28", "28", "28", "27", "30", "30", "27", "30", "29", "open22"],
    pcos: ["51", "53", "34", "59", "88", "open61"],
    minimal: ["30", "32", "34", "60!", "34", "31", "35", "32", "29", "26", "open7"],
    perimenopause: ["20?", "24", "42", "21", "57", "22", "66", "30", "47", "open36"],
    "combined-pill": ["30", "25", "30", "27", "29", "28", "27", "28", "28", "28", "27", "29", "open10"],
    "near-empty": ["open107"],
    "own-vocabulary": ["27", "32", "32", "32", "34", "28", "33", "26", "34", "33", "28", "open3"],
    "wellness-diary": ["27", "28", "29", "28", "25", "33", "61!", "28", "29", "29", "29", "open9"],
    "calendar-only": ["28", "29", "29", "29", "29", "94!", "29", "29", "29", "29", "open9"],
    "smart-cup-hmb": ["27", "28", "27", "28", "28", "29", "28", "27", "28", "28", "30", "26", "open14"],
    wearable: ["24", "30", "33", "30", "33", "32", "30", "29", "31", "31", "31", "open15"],
    "post-ablation": [],
  };
  for (const [name, exp] of Object.entries(expected)) test(name, () => expect(lengths(view(sample(name)).a)).toEqual(exp));

  test("copper-iud: spotting the day before a period does not move cycle day 1", () => {
    const { vm, a } = view(sample("copper-iud"));
    const c = a.cycles.find((c) => c.start === "2026-04-29")!;
    expect(vm.days[c.s - 1].flow).toBe(1); // spotting on Apr 28
    expect(a.spotting.some((s) => s.start === "2026-04-28")).toBe(true);
  });

  test("combined-pill: bleeds are called withdrawal bleeds", () => {
    const { a } = view(sample("combined-pill"));
    expect(a.allWithdrawal).toBe(true);
    expect(a.statements[0].text).toMatch(/^13 withdrawal bleeds; 12 bleed-to-bleed intervals measured/);
  });

  test("perimenopause: a genuinely long, well-tracked cycle is not flagged", () => {
    const { a } = view(sample("perimenopause"));
    expect(a.cycles.find((c) => c.length === 66)!.suspect).toBe(false);
    expect(a.cycleStats).toMatchObject({ min: 21, max: 66 });
  });
});

describe("the minimal persona's unlogged period", () => {
  const { a } = view(sample("minimal"));
  test("the 60-day cycle is excluded from the range, with the reason stated", () => {
    const c = a.cycles.find((c) => c.length === 60)!;
    expect(c.suspect).toBe(true);
    expect(c.suspectWhy).toBe("gap");
    expect(c.used).toBe(false);
    expect(a.cycleStats).toEqual({ n: 9, median: 32, min: 26, max: 35 });
    const st = a.statements.find((s) => s.text.includes("60 days"))!;
    expect(st.caution).toBe(true);
    expect(st.text).toMatch(/no entries of any kind .* may have gone unlogged\. Not counted in the range\./);
  });
  test("no statement presents 60 days as a measured cycle length or calls it a long cycle", () => {
    const first = a.statements[0].text;
    expect(first).toContain("range 26–35");
    expect(a.statements.map((s) => s.text).join(" ")).not.toMatch(/infrequent|oligo|amenorr|long cycle/i);
  });
  test("the summary says the lengths assume every period was logged", () => {
    expect(a.statements.some((s) => /assume every period was logged/.test(s.text))).toBe(true);
  });
});

describe("explicit negative versus not recorded", () => {
  const b = bundle(
    window("2026-01-01", "2026-01-10"),
    bleed("2026-01-01", false), // explicit no bleeding
    // Jan 2: nothing
    bleed("2026-01-03", false), flow("2026-01-03", "none"), // explicit no flow
    bleed("2026-01-04", true), flow("2026-01-04", "heavy"),
    obs(cc(LOINC, "72514-3"), "2026-01-05", { valueQuantity: { value: 0, unit: "{score}", system: "http://unitsofmeasure.org", code: "{score}" } }),
    obs(cc(SCT, "364316005"), "2026-01-06", { valueCodeableConcept: cc(PROP, "no-sexual-intercourse") }),
    obs(cc(PROP, "contraceptive-pill-taken"), "2026-01-07", { valueBoolean: false }),
    { resourceType: "MedicationStatement", status: "not-taken", medicationCodeableConcept: cc(SCT, "38268001"), effectiveDateTime: "2026-01-08" },
    { resourceType: "MedicationStatement", status: "completed", medicationCodeableConcept: cc(SCT, "38268001"), effectiveDateTime: "2026-01-09" },
  );
  const { vm, a } = view(b);
  const d = (date: string) => vm.days[vm.index(date)];
  test("bleeding: false, null and true stay distinct, and render differently", () => {
    expect(d("2026-01-01").bleeding).toBe(false);
    expect(d("2026-01-02").bleeding).toBe(null);
    expect(d("2026-01-03")).toMatchObject({ bleeding: false, flow: 0 });
    expect(d("2026-01-04")).toMatchObject({ bleeding: true, flow: 4 });
    expect([bleedClass(d("2026-01-01")), bleedClass(d("2026-01-02")), bleedClass(d("2026-01-04"))]).toEqual(["f0", "nr", "f4"]);
  });
  test("other explicit negatives are values, absence is null", () => {
    expect(d("2026-01-05").pain).toBe(0);
    expect(d("2026-01-06").pain).toBe(null);
    expect(d("2026-01-06").sex).toBe("none");
    expect(d("2026-01-05").sex).toBe(null);
    expect(d("2026-01-07").pill).toBe(false);
    expect(d("2026-01-06").pill).toBe(null);
    expect(d("2026-01-08").meds).toEqual([{ key: `${SCT}|38268001`, label: "Ibuprofen", known: true, taken: false }]);
    expect(d("2026-01-09").meds[0].taken).toBe(true);
    expect(d("2026-01-10").meds).toEqual([]);
  });
  test("days with nothing recorded are never counted as explicit no", () => {
    expect(a.tracking.find((t) => t.label === "Bleeding (yes/no)")!.note).toBe("1 bleeding, 2 explicit no bleeding");
  });
  test("a long stretch with no entries is reported as unknown, not as no bleeding", () => {
    const b2 = bundle(window("2026-01-01", "2026-06-30"), bleed("2026-01-01", true), flow("2026-01-01", "moderate"), bleed("2026-01-02", true), flow("2026-01-02", "light"));
    const st = view(b2).a.statements.find((s) => s.text.startsWith("No bleeding recorded for"))!;
    expect(st.text).toContain("No daily entries at all in that span; it is unknown whether there was bleeding.");
    expect(st.caution).toBe(true);
  });
});

describe("unknown codes are shown as unknown, not dropped", () => {
  const b = bundle(
    window("2026-01-01", "2026-01-31"),
    obs(cc(CYC, "symptom"), "2026-01-02", { valueCodeableConcept: cc(SCT, "999999001") }), // unknown, no display
    obs(cc(CYC, "symptom"), "2026-01-03", { valueCodeableConcept: cc(SCT, "999999002", "Jaw pain") }), // unknown, with display
    obs(cc(PROP, "cervical-mucus"), "2026-01-04", { valueCodeableConcept: cc(PROP, "mucus-spinnbarkeit") }), // outside the scale
    obs(cc("http://example.com/app", "hydration"), "2026-01-05", { valueQuantity: { value: 2, unit: "L", code: "L" } }), // unknown series
    { resourceType: "MedicationStatement", status: "not-taken", medicationCodeableConcept: cc("http://www.nlm.nih.gov/research/umls/rxnorm", "000000"), effectiveDateTime: "2026-01-06" },
    { resourceType: "Encounter", status: "finished" }, // a resource type this viewer does not show
    obs(cc("http://loinc.org", "8659-5"), "2026-01-01", { effectivePeriod: { start: "2026-01-01", end: "2026-01-31" }, valueCodeableConcept: cc(LOINC, "LA99999-9") }),
  );
  const { vm, a } = view(b);
  test("symptom without a display gets an 'Unrecognised code' label and still counts", () => {
    expect(vm.labels.get(`${SCT}|999999001`)).toEqual({ label: "Unrecognised code SNOMED CT 999999001", known: false });
    expect(vm.days[1].symptoms).toEqual([`${SCT}|999999001`]);
    expect(a.present.symptoms).toBe(2);
  });
  test("a display carried by the Bundle is used", () => {
    expect(vm.labels.get(`${SCT}|999999002`)).toEqual({ label: "Jaw pain", known: true });
  });
  test("value outside a scale, unknown series, unknown medication, unknown resource, unknown method are all kept", () => {
    expect(vm.otherEntries.map((e) => e.text)).toContain("Cervical mucus: Unrecognised code cycle-year mucus-spinnbarkeit");
    expect(vm.otherEntries.some((e) => e.text.startsWith("Encounter"))).toBe(true);
    expect(vm.otherSeries).toHaveLength(1);
    expect(vm.otherSeries[0]).toMatchObject({ label: "Unrecognised code http://example.com/app hydration", labelled: false });
    expect(vm.days[5].meds[0]).toMatchObject({ label: "Unrecognised code RxNorm 000000", known: false, taken: false });
    expect(vm.intervals).toEqual([expect.objectContaining({ group: "contraception", label: "Unrecognised code LOINC LA99999-9" })]);
  });
  test("they appear on the rendered page", () => {
    const { html } = renderRecord(vm, a, "test");
    for (const t of ["Unrecognised code SNOMED CT 999999001", "Jaw pain", "mucus-spinnbarkeit", "hydration", "Unrecognised code RxNorm 000000", "Encounter"]) expect(html).toContain(t);
  });
});

describe("rendering", () => {
  test("every sample renders; sections for untracked categories are absent", () => {
    for (const s of SAMPLES) {
      const { vm, a } = view(sample(s.name));
      const { html } = renderRecord(vm, a, s.name);
      expect(html).toContain('id="summary"');
      if (!a.present.bbt && !a.present.mucus && !a.present.ovTest && !a.present.skinTemp) expect(html).not.toContain('id="fertility"');
      if (!a.present.mood && !a.present.energy && !a.present.sleep) expect(html).not.toContain('id="wellbeing"');
    }
    const near = view(sample("near-empty"));
    const html = renderRecord(near.vm, near.a, "").html;
    for (const id of ["cycles", "fertility", "symptoms", "wellbeing", "sex", "tests", "meds", "other"]) expect(html).not.toContain(`id="${id}"`);
  });
});

import { ageOn, fmtBirth } from "../src/render.ts";
describe("birth date and age", () => {
  test("age only when the precision allows it", () => {
    expect(ageOn("1994-02-09", "2026-12-07")).toBe(32);
    expect(ageOn("1994-12-09", "2026-12-07")).toBe(31);
    expect(ageOn("1988-11", "2027-01-31")).toBe(38);
    expect(ageOn("1988-01", "2027-01-31")).toBe(null);
    expect(ageOn("1988", "2027-01-31")).toBe(null);
    expect([fmtBirth("1994-02-09"), fmtBirth("1988-11"), fmtBirth("1990")]).toEqual(["Feb 9, 1994", "Nov 1988", "1990"]);
  });
});

/* ---------- the clinical-context features ---------- */

const texts = (a: ReturnType<typeof analyse>) => a.statements.map((s) => s.text).join(" \n");

describe("post-ablation: absent bleeding is expected", () => {
  const { vm, a } = view(sample("post-ablation"));
  test("the ablation before the window is surgical history, not a fact in the window", () => {
    expect(vm.surgicalHistory).toEqual([{ kind: "endometrial-ablation", label: "Endometrial ablation", date: "2023-05" }]);
    expect(vm.procedures).toEqual([]);
    expect(vm.window.start).toBe("2026-02-01");
    expect(a.noBleedingExpected?.kind).toBe("endometrial-ablation");
  });
  test("the summary says bleeding is not expected, and never calls it amenorrhoea, menopause needing explanation, or long cycles", () => {
    const t = texts(a);
    expect(t).toMatch(/Endometrial ablation in May 2023, before this record: bleeding is not expected after it, so its absence is not amenorrhoea and not menopause/);
    expect(t).not.toMatch(/No bleeding recorded for \d+ days/);
    expect(t).not.toMatch(/infrequent|oligo|long cycle|cycles? measured/i);
    expect(a.figo.applicable).toBe(false);
    expect(a.figo.why).toMatch(/not expected after the endometrial ablation/);
    expect(a.figo.pcos).toBeNull();
  });
  test("ovarian cycles are seen in the temperatures", () => {
    expect(a.tempRises.bbt.length).toBeGreaterThanOrEqual(8);
    expect(t2()).toMatch(/sustained rises .* consistent with ovarian cycles continuing/);
    function t2() { return texts(a); }
  });
  test("conditions keep the stated status and onset", () => {
    expect(vm.conditions).toEqual([{ key: `${SCT}|784314006`, label: "Adenomyosis", known: true, status: "resolved", onset: "2021", verification: null }]);
  });
  test("the screening answers agree with the log, and are shown as answered", () => {
    expect(a.answers.map((x) => [x.label, x.text, x.differs])).toEqual([["Number of menstrual periods per year", "0 a year", false], ["A menstrual period within the last year", "No", false]]);
    const html = renderRecord(vm, a, "").html;
    expect(html).toContain('id="answers"');
    expect(html).toContain("Surgery before this record");
    expect(html).toContain("Reported by the person");
    expect(html).toContain('id="fertility"'); // the whole-window temperature chart
  });
});

describe("calendar-only: completeness statements", () => {
  const { vm, a } = view(sample("calendar-only"));
  test("statements are read with their ranges", () => {
    expect(vm.coverage.map((c) => `${c.series} ${c.start} ${c.end} ${c.status}`)).toEqual([
      "bleeding 2026-01-01 2026-06-11 complete", "bleeding 2026-06-12 2026-08-27 incomplete", "bleeding 2026-08-28 2026-12-31 complete"]);
    expect(vm.source).toEqual({ name: "Google Calendar", version: null });
  });
  test("unlogged days in complete ranges are inferred, never recorded; the incomplete range is left unknown", () => {
    const d = (date: string) => vm.days[vm.index(date)];
    expect(d("2026-01-20")).toMatchObject({ bleeding: null, bleedInferred: true });
    expect(bleedClass(d("2026-01-20"))).toBe("fi");
    expect(d("2026-07-15")).toMatchObject({ bleeding: null, bleedInferred: false });
    expect(bleedClass(d("2026-07-15"))).toBe("nr");
    expect(vm.days.some((x) => x.bleeding === false)).toBe(false); // the calendar has no recorded negatives
  });
  test("the cycle across the summer gap is not counted, because that log is stated to be incomplete", () => {
    const c = a.cycles.find((x) => x.length === 94)!;
    expect(c).toMatchObject({ suspect: true, suspectWhy: "stated", used: false });
    expect(texts(a)).toMatch(/measured 94 days, but the bleeding log for Jun 12 – Aug 27, 2026 is stated to be incomplete/);
    expect(texts(a)).toMatch(/whether there was bleeding then is unknown/);
    expect(a.figo.pcos).toBeNull(); // the 94-day cycle is not a cycle over 90 days
  });
  test("cycles inside complete ranges are counted without the usual guesses", () => {
    expect(a.cycleStats).toMatchObject({ n: 9, min: 28, max: 29 });
    expect(a.figo.findings.find((f) => f.parameter === "Frequency")!.value).toMatch(/^normal \(median 29 days/);
  });
  test("the inferred days are not in the exported Bundle", () => {
    const b = sample("calendar-only");
    transformBundle(b);
    expect(JSON.stringify(b)).not.toContain("inferred");
    expect(b.entry.filter((e: any) => e.resource.valueBoolean === false)).toHaveLength(0);
  });
});

describe("smart-cup-hmb: measured fluid volume", () => {
  const { vm, a } = view(sample("smart-cup-hmb"));
  test("per-period totals add the measured days", () => {
    expect(a.volume.length).toBe(13);
    for (const r of a.volume) expect(r.total).toBe(r.perDay.reduce((s, x) => s + (x.ml ?? 0), 0));
    expect(vm.conditions.map((c) => c.label)).toEqual(["Uterine fibroids (leiomyoma)", "Iron deficiency anaemia"]);
  });
  test("the page explains fluid is not blood, and does not apply 80 mL of blood to fluid", () => {
    const html = renderRecord(vm, a, "").html;
    expect(html).toContain("Fluid is not blood.");
    expect(html).toContain("Creinin 2023");
    expect(html).toContain("PMID 3969232");
    expect(html).toMatch(/does not say whether 80 mL of blood was exceeded/);
    expect(texts(a)).not.toMatch(/heavy menstrual bleeding|over 80 mL|exceeds 80/i);
  });
  test("the myomectomy inside the window is a change point", () => {
    expect(texts(a)).toMatch(/Since myomectomy on Jul 30, 2026: period length median/);
  });
});

describe("wearable: nightly skin temperature", () => {
  const { vm, a } = view(sample("wearable"));
  test("it is its own series, never pooled with basal temperature", () => {
    expect(vm.skinTemp).toEqual({ kind: "deviation", unit: "Cel" });
    expect(vm.days.some((d) => d.bbt != null)).toBe(false);
    expect(vm.days.filter((d) => d.skinTemp != null).length).toBeGreaterThan(300);
  });
  test("charted per cycle, labelled as a deviation", () => {
    const { html, charts } = renderRecord(vm, a, "");
    expect(html).toContain('id="fertility"');
    const svg = charts.find((c) => c.id.startsWith("fc"))!.draw(600, 16);
    expect(svg).toContain("difference from the device&#39;s baseline".replace("&#39;", "'"));
    expect(svg).not.toContain("Basal temperature");
  });
});

import { CRITERIA, figoPattern } from "../src/figo.ts";
describe("FIGO terms and the PCOS-guideline criteria", () => {
  test("every threshold lives in CRITERIA", () => {
    expect(CRITERIA.figo).toMatchObject({ frequencyLow: 24, frequencyHigh: 38, durationMax: 8, absentDays: 90 });
    expect(CRITERIA.pcosGuideline).toMatchObject({ shortCycle: 21, longCycle: 35, cyclesPerYear: 8, veryLongCycle: 90 });
  });
  test("below the minimum nothing is assessed; irregular cycles need more and carry a caveat", () => {
    const base = { periodLengths: [5, 5], spotting: [], cyclesWithSpotting: 0, cyclesExamined: 2, longestNoBleed: 0, age: 30, periods: 3, windowDays: 365 };
    const two = figoPattern({ ...base, cycleLengths: [28, 29] });
    expect(two.findings.map((f) => [f.parameter, f.value])).toEqual([
      ["Frequency", "not assessed (2 cycles; 3 needed)"], ["Duration", "not assessed (2 periods; 3 needed)"],
      ["Regularity", "not assessed (2 cycles; 3 needed)"], ["Intermenstrual bleeding", "not assessed (2 cycles examined; 3 needed)"],
    ]);
    const three = figoPattern({ ...base, cycleLengths: [28, 29, 30], periodLengths: [5, 5, 6], cyclesExamined: 3 });
    expect(three.findings[0]).toMatchObject({ value: "normal (median 29 days; normal 24–38)", evidence: "3 cycles" });
    expect(three.findings[0].caveat).toBeUndefined();
    const irr = figoPattern({ ...base, cycleLengths: [24, 45, 30, 50, 28] });
    expect(irr.irregular).toBe(true);
    expect(irr.findings[0].caveat).toMatch(/at least 6 cycles are needed when cycles vary/);
  });
  test("pcos: consistent with irregular cycles, worded as such", () => {
    const { vm, a } = view(sample("pcos"));
    expect(a.figo.pcos!.met).toContain("4 cycles over 35 days");
    const html = renderRecord(vm, a, "").html;
    expect(html).toContain("Consistent with irregular cycles");
    expect(html).toContain("not a diagnosis");
    expect(html).toContain("doi:10.1002/ijgo.12666");
  });
  test("perimenopause: the PCOS guideline's criteria are not applied", () => {
    const { a } = view(sample("perimenopause"));
    expect(a.figo.pcos).toBeNull();
    expect(a.figo.pcosNote).toMatch(/perimenopause is reported/);
  });
  test("age only from a birth date that gives it", () => {
    expect(view(sample("copper-iud")).a.age).toBe(32);
    expect(view(sample("calendar-only")).a.age).toBeNull(); // a birth year alone
  });
});

describe("screening answers beside the log", () => {
  test("an answer that differs from the log is marked, neither taken as wrong", () => {
    const LA = (c: string) => cc(LOINC, c);
    const days: any[] = [];
    for (let m = 0; m < 12; m++) for (let k = 0; k < 4; k++) days.push(bleed(`2026-${String(m + 1).padStart(2, "0")}-${String(3 + k).padStart(2, "0")}`, true));
    const b = bundle(window("2026-01-01", "2026-12-31"), ...days,
      obs(LA("92656-8"), "2026-01-01", { valueQuantity: { value: 5, unit: "/a", system: "http://unitsofmeasure.org", code: "/a" } }));
    const { vm, a } = view(b);
    expect(vm.answers).toEqual([{ question: "periods-per-year", code: "92656-8", label: "Number of menstrual periods per year", date: "2026-01-01", answer: "5", text: "5 a year", num: 5 }]);
    expect(a.answers[0]).toMatchObject({ differs: true });
    expect(renderRecord(vm, a, "").html).toContain("Neither is taken to be wrong.");
  });
});

describe("a reduced card", () => {
  test("the SUBSETTED Bundle tag shows the reduced notice near the top; untagged records do not", () => {
    const b = sample("copper-iud");
    const plainView = view(b);
    expect(plainView.vm.reduced).toBe(false);
    expect(renderRecord(plainView.vm, plainView.a, "test").html).not.toContain("reduced-note");
    const tagged = { ...b, meta: { tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" }] } };
    const v = view(tagged);
    expect(v.vm.reduced).toBe(true);
    const html = renderRecord(v.vm, v.a, "test").html;
    expect(html).toContain("This record was reduced to fit.");
    expect(html.indexOf("reduced-note")).toBeLessThan(html.indexOf('id="summary"'));
  });
});

describe("vital signs and readings with components", () => {
  test("vitals-follow-up: blood pressure, heart rate and weight are vital-sign series; nothing else is left over", () => {
    const { vm, a } = view(sample("vitals-follow-up"));
    expect(vm.otherSeries.map((s) => [s.label, s.vital]).sort()).toEqual([["Blood pressure", true], ["Body weight", true], ["Heart rate", true]]);
    expect(vm.otherEntries).toEqual([]);
    expect(vm.issues).toEqual([]);
    const bp = vm.otherSeries.find((s) => s.label === "Blood pressure")!;
    // components arrive diastolic first (canonical order); the reading reads systolic/diastolic
    const first = bp.values[0];
    const sys = first.parts!.find((p) => p.label === "Systolic blood pressure")!.num!, dia = first.parts!.find((p) => p.label === "Diastolic blood pressure")!.num!;
    expect(sys).toBeGreaterThan(dia);
    expect(first.text).toBe(`${sys}/${dia} mmHg`);
    const d = vm.days[vm.index(first.date)];
    expect(d.vitals[bp.key]).toBe(`${sys}/${dia} mmHg`);
    expect(d.other).toEqual([]);
    const html = renderRecord(vm, a, "test").html;
    expect(html).toContain('id="vitals"');
    expect(html).not.toContain('id="other"');
    expect(a.statements.some((s) => /^Vital signs: blood pressure on \d+ days \(median \d+\/\d+ mmHg\); heart rate on \d+ days \(median \d+ per minute\); body weight on \d+ days \(median [\d.]+ kg\)/.test(s.text))).toBe(true);
  });
  test("any reading with components is read generically, in the order given, when it is not blood pressure", () => {
    const b = bundle(window("2026-01-01", "2026-01-10"), {
      resourceType: "Observation", status: "final", code: cc("https://example.org/app", "grip", "Grip strength"), effectiveDateTime: "2026-01-02",
      component: [
        { code: cc("https://example.org/app", "left", "Left hand"), valueQuantity: { value: 31, unit: "kg", system: "http://unitsofmeasure.org", code: "kg" } },
        { code: cc("https://example.org/app", "right", "Right hand"), valueQuantity: { value: 34, unit: "kg", system: "http://unitsofmeasure.org", code: "kg" } },
      ],
    });
    const { vm } = view(b);
    expect(vm.otherSeries.length).toBe(1);
    const s = vm.otherSeries[0];
    expect(s.vital).toBe(false);
    expect(s.components!.map((c) => c.label)).toEqual(["Left hand", "Right hand"]);
    expect(s.values[0].text).toBe("Left hand 31 kg; Right hand 34 kg");
    expect(vm.days[1].other).toEqual(["Grip strength: Left hand 31 kg; Right hand 34 kg"]);
  });
});
