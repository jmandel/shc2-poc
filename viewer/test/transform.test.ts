/**
 * Bundle -> view model -> derived summary. Runs on the sample Bundles that build.ts
 * embeds (run `bun build.ts` first; `bun run test` does both) and on small hand-made Bundles.
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../src/generated/samples.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { bleedClass, renderRecord } from "../src/render.ts";
import { CYCLE_YEAR_CS } from "../src/vocab.ts";

const sample = (name: string) => {
  const s = SAMPLES.find((x) => x.name === name);
  if (!s) throw new Error(`no sample ${name}`);
  return JSON.parse(new TextDecoder().decode(Bun.gunzipSync(Buffer.from(s.gz, "base64"))));
};
const view = (bundle: any) => { const vm = transformBundle(bundle); return { vm, a: analyse(vm) }; };
const lengths = (a: ReturnType<typeof analyse>) =>
  a.cycles.map((c) => (c.length == null ? `open${c.daysSoFar}` : `${c.length}${c.startUncertain ? "?" : ""}${c.suspect ? "!" : ""}`));

/* ---------- a small Bundle builder ---------- */
const SCT = "http://snomed.info/sct", LOINC = "http://loinc.org", CYC = "https://cycle.fhir.me/CodeSystem/cycle", PROP = "https://shc2-poc.smarthealth.cards/CodeSystem/cycle-year";
const cc = (system: string, code: string, display?: string) => ({ coding: [display ? { system, code, display } : { system, code }] });
const obs = (code: any, date: string, value: object) => ({ resourceType: "Observation", status: "final", code, effectiveDateTime: date, ...value });
const bleed = (date: string, v: boolean) => obs(cc(CYC, "menstrual-bleeding"), date, { valueBoolean: v });
const flow = (date: string, f: string) => obs(cc(CYC, "menstrual-flow"), date, { valueCodeableConcept: cc(CYC, `flow-${f}`) });
const window = (start: string, end: string) => ({ resourceType: "Observation", status: "final", code: cc(PROP, "tracking-window"), effectivePeriod: { start, end } });
const bundle = (...resources: any[]) => ({ resourceType: "Bundle", type: "collection", entry: resources.map((resource, i) => ({ fullUrl: `resource:${i}`, resource })) });

describe("sample Bundles", () => {
  test("all nine samples are present", () => {
    expect(SAMPLES.map((s) => s.name)).toEqual(["power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "own-vocabulary", "wellness-diary"]);
  });

  // Drift check between this viewer's code table and the cycle-year mapping: built-in-only samples
  // must be read with nothing left over and no inconsistencies.
  for (const name of ["power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty"]) {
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
    expect(vm.otherSeries.map((s) => s.label).sort()).toEqual(["Cervix position", "Emotions", "Energy (5-point)", "Headache", "Menstrual cramp", "Wrist temperature deviation from baseline"]);
    expect(new Set(vm.otherEntries.map((e) => e.text))).toEqual(new Set(["Sexual activity: Solo sex / masturbation"]));
    expect(vm.intervals.map((i) => i.label)).toEqual(["Diaphragm or cervical cap"]);
  });

  test("identity: the two named samples carry a name and birth date; the others have an identity-free Patient", () => {
    for (const s of SAMPLES) {
      const { vm } = view(sample(s.name));
      expect(vm.patient.present).toBe(true);
      expect(vm.subjectProblems.count).toBe(0);
      const exp = s.name === "copper-iud" ? ["Sam Rivera", "1994-02-09"] : s.name === "own-vocabulary" ? ["Jordan Lee Testperson", "1988-11"] : [null, null];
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

  test("samples use the current cycle-year CodeSystem URL; Bundles with its former URLs are still read", () => {
    const json = JSON.stringify(sample("power-tracker"));
    expect(json).toContain(CYCLE_YEAR_CS);
    for (const old of ["https://codex.smarthealth.cards/CodeSystem/cycle-year", "https://example.org/fhir/CodeSystem/cycle-proposed"]) {
      const { vm } = view(JSON.parse(json.replaceAll(CYCLE_YEAR_CS, old)));
      expect(vm.otherEntries).toEqual([]);
      expect(vm.otherSeries).toEqual([]);
    }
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
    { resourceType: "Condition", code: cc(SCT, "237055002") }, // a resource type this viewer does not show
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
    expect(vm.otherEntries.some((e) => e.text.startsWith("Condition"))).toBe(true);
    expect(vm.otherSeries).toHaveLength(1);
    expect(vm.otherSeries[0]).toMatchObject({ label: "Unrecognised code http://example.com/app hydration", labelled: false });
    expect(vm.days[5].meds[0]).toMatchObject({ label: "Unrecognised code RxNorm 000000", known: false, taken: false });
    expect(vm.intervals).toEqual([expect.objectContaining({ group: "contraception", label: "Unrecognised code LOINC LA99999-9" })]);
  });
  test("they appear on the rendered page", () => {
    const { html } = renderRecord(vm, a, "test");
    for (const t of ["Unrecognised code SNOMED CT 999999001", "Jaw pain", "mucus-spinnbarkeit", "hydration", "Unrecognised code RxNorm 000000", "Condition"]) expect(html).toContain(t);
  });
});

describe("rendering", () => {
  test("every sample renders; sections for untracked categories are absent", () => {
    for (const s of SAMPLES) {
      const { vm, a } = view(sample(s.name));
      const { html } = renderRecord(vm, a, s.name);
      expect(html).toContain('id="summary"');
      if (!a.present.bbt && !a.present.mucus && !a.present.ovTest) expect(html).not.toContain('id="fertility"');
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
