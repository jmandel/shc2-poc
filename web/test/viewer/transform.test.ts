/**
 * Bundle -> view model -> derived summary. Runs on the sample Bundles built here from
 * codecs/cycle-log/sample.ts and toBundle (the same Bundles the codec must emit; the
 * build checks that) and on small hand-made Bundles. Needs no build and no codec.
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { DEVICE_REF, KEY_ORDER, stringify, SUBJECT, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { addDays as addModelDays, ccToKey, datedSpan, datePart, normalize, PER_DAY_SERIES, perDaySeries, validate } from "../../../codecs/cycle-log/model-lib.ts";
import { CODEC_KEYS, DEVICE_REF as DEVICE_REF_C, SUBJECT as SUBJECT_C } from "../../core/viewer/contract.ts";
import { stampOf, transformBundle } from "../../core/viewer/transform.ts";
import { analyse } from "../../core/viewer/derive.ts";
import { CYCLE_LOG_CS } from "../../core/viewer/vocab.ts";
import { CRITERIA, figoPattern } from "../../core/viewer/figo.ts";
import {
  ageOn,
  bleedClass,
  buildDayPanelRows,
  extractDayPanelView,
  fmtBirth,
} from "../../core/viewer/view-models/cycle-log.ts";
import { cycleLogCard, renderReactCardToView } from "../../components/cards/index.ts";

const renderCycleHtml = (bundle: any, label = "test") =>
  renderReactCardToView(cycleLogCard, {
    source: { kind: "sample", name: label || "test" },
    bundle,
    text: "",
    label,
    hasCard: false,
    bundleBytes: JSON.stringify(bundle).length,
    qrVersion: null,
  }).html;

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
const SCT = "http://snomed.info/sct", LOINC = "http://loinc.org", CYC = CYCLE_LOG_CS, PROP = CYCLE_LOG_CS;
const cc = (system: string, code: string, display?: string) => ({ coding: [display ? { system, code, display } : { system, code }] });
const obs = (code: any, date: string, value: object) => ({ resourceType: "Observation", status: "final", code, effectiveDateTime: date, ...value });
const bleed = (date: string, v: boolean) => obs(cc(CYC, "menstrual-bleeding"), date, { valueBoolean: v });
const flow = (date: string, f: string) => obs(cc(CYC, "menstrual-flow"), date, { valueCodeableConcept: cc(CYC, `flow-${f}`) });
// a Patient first, as the codec writes it (contract.ts refuses anything else)
const bundle = (...resources: any[]) => ({ resourceType: "Bundle", type: "collection", entry: [{ resourceType: "Patient" }, ...resources].map((resource, i) => ({ fullUrl: `resource:${i}`, resource: { ...resource, id: String(i) } })) });
const bundleAt = (timestamp: string, ...resources: any[]) => ({ ...bundle(...resources), timestamp });

describe("sample Bundles", () => {
  test("all twenty samples are present", () => {
    expect(SAMPLES.map((s) => s.name)).toEqual(["power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "own-vocabulary", "wellness-diary",
      "calendar-only", "smart-cup-hmb", "wearable", "post-ablation", "vitals-follow-up", "timestamped", "bp-twice-daily", "med-doses", "bbt-exclusions-and-fever", "text-tags", "offline-displays"]);
  });

  test("v2 clinical semantics: medication doses, temperature exclusions, and LOINC 8310-5 separation", () => {
    const { vm: vmMed, a: aMed } = view(sample("med-doses"));
    expect(vmMed.otherEntries).toEqual([]);
    const doseDay = vmMed.days.find((d) => d.meds.some((m) => m.dose != null))!;
    expect(doseDay).toBeDefined();
    expect(doseDay.meds.some((m) => /\d+\s*mg/.test(m.dose ?? ""))).toBe(true);
    const exclSkin = vmMed.days.find((d) => d.skinTempExcluded)!;
    expect(exclSkin).toBeDefined();
    expect(exclSkin.entries.skinTemp?.[0]?.excludeReason).toBeDefined();
    expect(aMed.present.meds).toBeGreaterThan(0);

    const { vm: vmBbt, a: aBbt } = view(sample("bbt-exclusions-and-fever"));
    expect(vmBbt.otherEntries).toEqual([]);
    // LOINC 8310-5 is a Body temperature vital sign, never conflated with BBT
    const feverSeries = vmBbt.otherSeries.find((s) => s.key === "http://loinc.org|8310-5")!;
    expect(feverSeries).toBeDefined();
    expect(feverSeries.vital).toBe(true);
    expect(feverSeries.label).toBe("Body temperature");
    // Excluded BBT readings are flagged and carry their reason (built-in or labelled escape)
    const exclBbtDays = vmBbt.days.filter((d) => d.bbtExcluded);
    expect(exclBbtDays.length).toBeGreaterThanOrEqual(8);
    expect(exclBbtDays.some((d) => d.entries.bbt?.[0]?.excludeReason === "Fever")).toBe(true);
    expect(exclBbtDays.some((d) => d.entries.bbt?.[0]?.excludeReason === "Electric blanket left on")).toBe(true);
    expect(aBbt.present.bbt).toBeGreaterThan(200);
  });

  // Drift check between this viewer's code table and the cycle-log mapping: built-in-only samples
  // must be read with nothing left over and no inconsistencies.
  for (const name of ["power-tracker", "copper-iud", "pcos", "minimal", "perimenopause", "combined-pill", "near-empty", "calendar-only", "smart-cup-hmb", "wearable", "post-ablation"]) {
    test(`${name}: every entry is understood`, () => {
      const b = sample(name);
      const { vm } = view(b);
      expect(vm.otherEntries).toEqual([]);
      expect(vm.otherSeries).toEqual([]);
      expect(vm.issues).toEqual([]);
      expect(vm.window.declared).toBe(vm.exportedAt != null);
      for (const [, l] of vm.labels) expect(l.label).not.toMatch(/^Unrecognised code/);
    });
  }

  test("exportedAt (Bundle.timestamp) is read, extends the display span, and renders in header meta", () => {
    const bPt = sample("power-tracker");
    const { vm } = view(bPt);
    expect(vm.exportedAt).toBe("2026-12-01T08:15:00-05:00");
    expect(vm.window).toEqual({ start: "2025-12-01", end: "2026-12-01", days: 366, declared: true });
    const html = renderCycleHtml(bPt, "test");
    expect(html).toContain("exported Dec 1, 2026");

    const bMin = sample("minimal");
    const { vm: vmMin } = view(bMin);
    expect(vmMin.exportedAt).toBeNull();
    expect(vmMin.window.declared).toBe(false);
    expect(renderCycleHtml(bMin, "test")).not.toContain("exported ");
  });

  test("a Bundle with zero dated entries renders cleanly without throwing", () => {
    for (const m of [{}, { conditions: [{ code: "pcos" as const, status: "active" as const }] }]) {
      const b = JSON.parse(stringify(toBundle(m)));
      const { vm } = view(b);
      expect(vm.window).toEqual({ start: "", end: "", days: 0, declared: false });
      expect(vm.days).toEqual([]);
      const html = renderCycleHtml(b, "test");
      expect(html).toContain("No dated entries");
      expect(html).not.toMatch(/NaN|undefined/);
    }
  });

  test("own-vocabulary: custom series and the one out-of-list value are kept, labelled from the Bundle", () => {
    const { vm } = view(sample("own-vocabulary"));
    expect(vm.otherSeries.map((s) => s.label).sort()).toEqual(["Cervix position", "Emotions", "Energy (5-point)", "Headache", "Menstrual cramp"]);
    expect(vm.skinTemp).toEqual({ kind: "deviation", unit: "Cel" });
    expect(new Set(vm.otherEntries.map((e) => e.text))).toEqual(new Set(["Sexual activity: Solo sex / masturbation"]));
    expect(vm.intervals.map((i) => i.label)).toEqual(["Diaphragm or cervical cap"]);
  });

  test("text-tags: text-only custom series, symptoms and escapes stay distinct and render cleanly", () => {
    const b = sample("text-tags");
    const { vm } = view(b);
    expect(vm.otherSeries.map((s) => s.label).sort()).toEqual(["Cervix position", "Emotions", "Energy (5-point)"]);
    expect(vm.otherSeries.every((s) => s.labelled)).toBe(true);
    expect([...vm.labels.values()].some((l) => l.label === "Brain fog" && l.known)).toBe(true);
    expect(new Set(vm.otherEntries.map((e) => e.text))).toEqual(new Set(["Sexual activity: Solo sex / masturbation"]));
    const html = renderCycleHtml(b, "test");
    expect(html).toContain("Brain fog");
    expect(html).toContain("Energy (5-point)");
    expect(html).toContain("Emotions");
    expect(html).toContain("Cervix position");
    expect(html).toContain("Solo sex / masturbation");
    expect(html).not.toMatch(/NaN|undefined|Unrecognised code|="null"/);
  });

  test("offline-displays: standard escape codes carry offline display and plain-text labels cleanly", () => {
    const b = sample("offline-displays");
    const { vm } = view(b);
    expect(vm.otherEntries).toEqual([]);
    expect(vm.conditions.map((c) => c.label)).toEqual(["Endometriosis", "High blood pressure"]);
    expect(vm.otherSeries.map((s) => [s.label, s.vital]).sort()).toEqual([["Blood pressure", true], ["Oral fever check", true]]);
    const medLabels = new Set(vm.days.flatMap((d) => d.meds.map((m) => m.label)));
    expect(medLabels).toContain("Blood pressure pill");
    expect(medLabels).toContain("Migraine rescue");
    expect(medLabels).toContain("Magnesium oxide 400 mg tablet");
    const symLabels = new Set([...vm.labels.values()].map((l) => l.label));
    expect(symLabels).toContain("Vomiting");
    const html = renderCycleHtml(b, "test");
    for (const t of ["High blood pressure", "Oral fever check", "Blood pressure pill", "Migraine rescue", "Vomiting"]) expect(html).toContain(t);
    expect(html).not.toMatch(/NaN|undefined|="null"/);
  });

  test("text-only CodeableConcepts work in every slot without coding arrays", () => {
    const txt = (text: string) => ({ text });
    const b = bundle(
      bleed("2026-01-01", true),
      obs(cc(CYC, "symptom"), "2026-01-01", { valueCodeableConcept: txt("Brain fog") }),
      obs(cc(CYC, "symptom"), "2026-01-01", { valueCodeableConcept: txt("Jaw clenching") }),
      { resourceType: "MedicationStatement", status: "completed", medicationCodeableConcept: txt("Evening primrose oil"), effectiveDateTime: "2026-01-02" },
      { resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] }, code: txt("Suspected adenomyosis") },
      { resourceType: "Procedure", status: "completed", code: txt("Diagnostic laparoscopy"), performedDateTime: "2026-01-03" },
      obs(txt("Supplement"), "2026-01-01", { effectivePeriod: { start: "2026-01-01", end: "2026-01-05" }, valueCodeableConcept: txt("CoQ10") }),
      obs(txt("Mood tag"), "2026-01-04", { valueCodeableConcept: txt("Calm") }),
      obs(cc(PROP, "cervical-mucus"), "2026-01-04", { valueCodeableConcept: txt("Unusual texture") }),
    );
    const { vm } = view(b);
    expect(vm.days[0]!.symptoms).toHaveLength(2);
    expect(vm.days[1]!.meds[0]).toMatchObject({ label: "Evening primrose oil", known: true, taken: true });
    expect(vm.conditions[0]).toMatchObject({ label: "Suspected adenomyosis", known: true, status: "active" });
    expect(vm.procedures[0]).toMatchObject({ kind: "other", label: "Diagnostic laparoscopy", date: "2026-01-03" });
    expect(vm.intervals[0]).toMatchObject({ group: "other", label: "Supplement: CoQ10" });
    expect(vm.otherSeries.map((s) => s.label)).toEqual(["Mood tag"]);
    expect(vm.otherEntries.map((e) => e.text)).toContain("Cervical mucus: Unusual texture");
    const html = renderCycleHtml(b, "test");
    for (const t of ["Brain fog", "Jaw clenching", "Evening primrose oil", "Suspected adenomyosis", "Diagnostic laparoscopy", "Supplement: CoQ10", "Mood tag", "Calm", "Unusual texture"]) {
      expect(html).toContain(t);
    }
    expect(html).not.toMatch(/NaN|undefined|Unrecognised code/);
  });

  test("identity: 17 named samples, calendar-only birth year, and minimal/near-empty identity-free Patients", () => {
    const expected: Record<string, [string | null, string | null]> = {
      "power-tracker": ["Elena Mercer", "1993-04-17"],
      "copper-iud": ["Sam Rivera", "1994-02-09"],
      pcos: ["Priya Patel", "1999-08-22"],
      minimal: [null, null],
      perimenopause: ["Hannah Kowalski", "1976-03"],
      "combined-pill": ["Maya Chen", "2001-11-05"],
      "near-empty": [null, null],
      "own-vocabulary": ["Jordan Lee Testperson", "1988-11"],
      "wellness-diary": ["Nadia Okafor", "1990-09"],
      "calendar-only": [null, "1995"],
      "smart-cup-hmb": ["Camila Alvarez", "1986-05-14"],
      wearable: ["Astrid Lindqvist", "1996-01-28"],
      "post-ablation": ["Claire Bennett", "1984"],
      "vitals-follow-up": ["Tessa Brooks", "1981-07-19"],
      timestamped: ["Mei Sato", "1992-10-03"],
      "bp-twice-daily": ["Sofia Morales", "1979-12"],
      "med-doses": ["Layla Haddad", "1991-06-11"],
      "bbt-exclusions-and-fever": ["Fiona Gallagher", "1995-02-24"],
      "text-tags": ["Alex Testperson", "1994-06"],
      "offline-displays": ["Morgan Testperson", "1982-09-14"],
    };
    for (const s of SAMPLES) {
      const { vm } = view(sample(s.name));
      expect(vm.patient.present).toBe(true);
      expect([vm.patient.name, vm.patient.birthDate], s.name).toEqual(expected[s.name]!);
    }
  });

  test("anything the codec cannot write fails loudly instead of being drawn", () => {
    const base = sample("minimal");
    const broken: [string, (b: any) => void][] = [
      ["missing local id", (b) => { delete b.entry[5].resource.id; }],
      ["local id mismatch", (b) => { b.entry[5].resource.id = "05"; }],
      ["no Patient", (b) => { b.entry.shift(); }],
      ["a second Patient", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "Patient", name: [{ family: "Other" }] } }); }],
      ["another subject", (b) => { b.entry[5].resource.subject = { reference: "Patient/someone-else" }; }],
      ["a resource type the codec never writes", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "Encounter", status: "finished" } }); }],
      ["a modifierExtension", (b) => { b.entry[5].resource.modifierExtension = [{ url: "http://example.org/x", valueBoolean: true }]; }],
      ["an amended Observation", (b) => { b.entry[5].resource.status = "amended"; }],
      ["a deceased Patient", (b) => { b.entry[0].resource.deceasedBoolean = true; }],
      ["an inactive Patient", (b) => { b.entry[0].resource.active = false; }],
      ["a name with a use", (b) => { b.entry[0].resource.name = [{ use: "old", family: "X" }]; }],
      ["a provisional Condition", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "Condition", verificationStatus: { coding: [{ code: "provisional" }] }, code: { coding: [{ system: SCT, code: "784314006" }] }, subject: { reference: "resource:0" } } }); }],
      ["an inactive Condition", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "inactive" }] }, code: { coding: [{ system: SCT, code: "784314006" }] }, subject: { reference: "resource:0" } } }); }],
      ["an active MedicationStatement", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "MedicationStatement", status: "active", medicationCodeableConcept: cc(SCT, "38268001"), subject: { reference: "resource:0" }, effectiveDateTime: "2025-03-01" } }); }],
      ["a Procedure not done", (b) => { b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "Procedure", status: "not-done", code: cc(SCT, "65200003"), subject: { reference: "resource:0" }, performedDateTime: "2025-03-01" } }); }],
      ["a Device with a status", (b) => { b.entry.splice(1, 0, { fullUrl: `resource:${b.entry.length}`, resource: { id: String(b.entry.length), resourceType: "Device", status: "inactive", deviceName: [{ name: "App", type: "user-friendly-name" }] } }); }],
      ["a value the codec never writes", (b) => { b.entry[5].resource.valueString = "x"; }],
    ];
    for (const [what, edit] of broken) {
      const b = structuredClone(base);
      edit(b);
      expect(() => transformBundle(b), what).toThrow(/Not a Bundle the cycle-log codec writes/);
    }
  });

  test("the contract's copies of the codec's key list and references are the codec's", () => {
    expect(CODEC_KEYS).toEqual(KEY_ORDER);
    expect([SUBJECT_C, DEVICE_REF_C]).toEqual([SUBJECT, DEVICE_REF]);
  });

  test("samples use the cycle-log CodeSystem URL the viewer reads", () => {
    expect(JSON.stringify(sample("power-tracker"))).toContain(`"${CYCLE_LOG_CS}"`);
  });
});

describe("cycle detection", () => {
  // Cycle lengths as MODEL.md §6.2 lists them "from the data"; ? = first period touches the window
  // start (not counted), ! = flagged as possibly hiding an unlogged period (not counted).
  const expected: Record<string, string[]> = {
    "power-tracker": ["33", "31", "30", "28", "27", "28", "28", "27", "29", "27", "open59"],
    "copper-iud": ["28?", "30", "28", "28", "28", "28", "27", "30", "30", "27", "30", "29", "open22"],
    pcos: ["51", "53", "34", "59", "88", "open61"],
    minimal: ["30?", "32", "34", "60!", "34", "31", "35", "32", "29", "26", "open5"],
    perimenopause: ["20?", "24", "42", "21", "57", "22", "66", "30", "47", "open36"],
    "combined-pill": ["30", "25", "30", "27", "29", "28", "27", "28", "28", "28", "27", "29", "open10"],
    "near-empty": ["open43"],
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
    expect(a.cycleStats).toEqual({ n: 8, median: 32, min: 26, max: 35 });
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
  const b = bundleAt(
    "2026-01-10T12:00:00+00:00",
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
    const b2 = bundleAt("2026-06-30T12:00:00+00:00", bleed("2026-01-01", true), flow("2026-01-01", "moderate"), bleed("2026-01-02", true), flow("2026-01-02", "light"));
    const st = view(b2).a.statements.find((s) => s.text.startsWith("No bleeding recorded for"))!;
    expect(st.text).toContain("No daily entries at all in that span; it is unknown whether there was bleeding.");
    expect(st.caution).toBe(true);
  });
});

describe("unknown codes are shown as unknown, not dropped", () => {
  const b = bundle(
    obs(cc(CYC, "symptom"), "2026-01-02", { valueCodeableConcept: cc(SCT, "999999001") }), // unknown, no display
    obs(cc(CYC, "symptom"), "2026-01-03", { valueCodeableConcept: cc(SCT, "999999002", "Jaw pain") }), // unknown, with display
    obs(cc(PROP, "cervical-mucus"), "2026-01-04", { valueCodeableConcept: cc(PROP, "mucus-spinnbarkeit") }), // outside the scale
    obs(cc("http://example.com/app", "hydration"), "2026-01-05", { valueQuantity: { value: 2, unit: "L", code: "L" } }), // unknown series
    { resourceType: "MedicationStatement", status: "not-taken", medicationCodeableConcept: cc("http://www.nlm.nih.gov/research/umls/rxnorm", "000000"), effectiveDateTime: "2026-01-06" },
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
  test("value outside a scale, unknown series, unknown medication, unknown method are all kept", () => {
    expect(vm.otherEntries.map((e) => e.text)).toContain("Cervical mucus: Unrecognised code cycle-log mucus-spinnbarkeit");
    expect(vm.otherSeries).toHaveLength(1);
    expect(vm.otherSeries[0]).toMatchObject({ label: "Unrecognised code http://example.com/app hydration", labelled: false });
    expect(vm.days[5].meds[0]).toMatchObject({ label: "Unrecognised code RxNorm 000000", known: false, taken: false });
    expect(vm.intervals).toEqual([expect.objectContaining({ group: "contraception", label: "Unrecognised code LOINC LA99999-9" })]);
  });
  test("they appear on the rendered page", () => {
    const html = renderCycleHtml(b, "test");
    for (const t of ["Unrecognised code SNOMED CT 999999001", "Jaw pain", "mucus-spinnbarkeit", "hydration", "Unrecognised code RxNorm 000000"]) expect(html).toContain(t);
  });
});

describe("rendering", () => {
  test("every sample renders; sections for untracked categories are absent", () => {
    for (const s of SAMPLES) {
      const bSample = sample(s.name);
      const { a } = view(bSample);
      const html = renderCycleHtml(bSample, s.name);
      expect(html).toContain('id="summary"');
      if (!a.present.bbt && !a.present.mucus && !a.present.ovTest && !a.present.skinTemp) expect(html).not.toContain('id="fertility"');
      if (!a.present.mood && !a.present.energy && !a.present.sleep) expect(html).not.toContain('id="wellbeing"');
    }
    const html = renderCycleHtml(sample("near-empty"), "");
    for (const id of ["cycles", "fertility", "symptoms", "wellbeing", "sex", "tests", "meds", "other"]) expect(html).not.toContain(`id="${id}"`);
  });
});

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
    expect(vm.conditions).toEqual([{ key: `${SCT}|784314006`, label: "Adenomyosis", known: true, status: "resolved", onset: "2021" }]);
  });
  test("the screening answers agree with the log, and are shown as answered", () => {
    expect(a.answers.map((x) => [x.label, x.text, x.differs])).toEqual([["Number of menstrual periods per year", "0 a year", false], ["A menstrual period within the last year", "No", false]]);
    const html = renderCycleHtml(sample("post-ablation"), "");
    expect(html).toContain('id="answers"');
    expect(html).toContain("Surgery before this record");
    expect(html).toContain("Reported by the person");
    expect(html).toContain('id="fertility"'); // the whole-window temperature chart
  });
});

describe("calendar-only: bleeding days only from a calendar", () => {
  const { vm, a } = view(sample("calendar-only"));
  test("source app is read and unlogged days stay not recorded", () => {
    expect(vm.source).toEqual({ name: "Google Calendar", version: null });
    const d = (date: string) => vm.days[vm.index(date)];
    expect(d("2026-01-20")).toMatchObject({ bleeding: null });
    expect(bleedClass(d("2026-01-20"))).toBe("nr");
    expect(d("2026-07-15")).toMatchObject({ bleeding: null });
    expect(bleedClass(d("2026-07-15"))).toBe("nr");
    expect(vm.days.some((x) => x.bleeding === false)).toBe(false); // the calendar has no recorded negatives
  });
  test("the cycle across the summer gap is not counted because of the long unlogged gap", () => {
    const c = a.cycles.find((x) => x.length === 94)!;
    expect(c).toMatchObject({ suspect: true, suspectWhy: "gap", used: false });
    expect(a.figo.pcos).toBeNull(); // the 94-day cycle is not a cycle over 90 days
  });
  test("cycles outside the summer gap are counted", () => {
    expect(a.cycleStats).toMatchObject({ n: 9, min: 28, max: 29 });
    expect(a.figo.findings.find((f) => f.parameter === "Frequency")!.value).toMatch(/^normal \(median 29 days/);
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
    const html = renderCycleHtml(sample("smart-cup-hmb"), "");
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
    const html = renderCycleHtml(sample("wearable"), "");
    expect(html).toContain('id="fertility"');
    const fertSection = /<section id="fertility">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
    expect(fertSection).toMatch(/difference from the device(?:&#39;|&#x27;|')s baseline/);
    expect(fertSection).not.toContain("Basal temperature");
  });
});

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
    const bPcos = sample("pcos");
    const { a } = view(bPcos);
    expect(a.figo.pcos!.met).toContain("4 cycles over 35 days");
    const html = renderCycleHtml(bPcos, "");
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
    const b = bundleAt("2026-12-31T12:00:00+00:00", ...days,
      obs(LA("92656-8"), "2026-01-01", { valueQuantity: { value: 5, unit: "/a", system: "http://unitsofmeasure.org", code: "/a" } }));
    const { vm, a } = view(b);
    expect(vm.answers).toEqual([{ question: "periods-per-year", code: "92656-8", label: "Number of menstrual periods per year", date: "2026-01-01", answer: "5", text: "5 a year", num: 5 }]);
    expect(a.answers[0]).toMatchObject({ differs: true });
    expect(renderCycleHtml(b, "")).toContain("Neither is taken to be wrong.");
  });
});

describe("a reduced card", () => {
  test("the SUBSETTED Bundle tag shows the reduced notice near the top; untagged records do not", () => {
    const b = sample("copper-iud");
    const plainView = view(b);
    expect(plainView.vm.reduced).toBe(false);
    expect(renderCycleHtml(b, "test")).not.toContain("reduced-note");
    const tagged = { ...b, meta: { tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" }] } };
    const v = view(tagged);
    expect(v.vm.reduced).toBe(true);
    const html = renderCycleHtml(tagged, "test");
    expect(html).toContain("This record was reduced to fit:");
    expect(html.indexOf("reduced-note")).toBeLessThan(html.indexOf('id="summary"'));
  });
});

describe("vital signs and readings with components", () => {
  test("vitals-follow-up: blood pressure, heart rate and weight are vital-sign series; nothing else is left over", () => {
    const bVitals = sample("vitals-follow-up");
    const { vm, a } = view(bVitals);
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
    expect(d.vitals[bp.key]![0]).toBe(`${sys}/${dia} mmHg`);
    expect(d.other).toEqual([]);
    const html = renderCycleHtml(bVitals, "test");
    expect(html).toContain('id="vitals"');
    expect(html).not.toContain('id="other"');
    expect(a.statements.some((s) => /^Vital signs: blood pressure on \d+ days \(median \d+\/\d+ mmHg\); heart rate on \d+ days \(median \d+ per minute\); body weight on \d+ days \(median [\d.]+ kg\)/.test(s.text))).toBe(true);
  });
  test("any reading with components is read generically, in the order given, when it is not blood pressure", () => {
    const b = bundleAt("2026-01-10T12:00:00+00:00", bleed("2026-01-01", false), {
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

describe("times of day", () => {
  test("stampOf keeps the local time and its offset as written; a date alone has no time", () => {
    expect(stampOf("2026-03-01T07:10:00-05:00")).toEqual({ local: "07:10", offset: "-05:00", minutes: 430 });
    expect(stampOf("2026-03-01T22:15:42+01:00")).toEqual({ local: "22:15:42", offset: "+01:00", minutes: 1335 });
    expect(stampOf("2026-03-01T06:00:00Z")?.offset).toBe("+00:00");
    expect(stampOf("2026-03-01")).toBeNull();
  });
  test("timestamped: the day panel shows each fact's time, with the offset only when it is not the record's usual one", () => {
    const { vm, a } = view(sample("timestamped"));
    expect(vm.usualOffset).toBe("-04:00"); // summer time covers most of the year
    const rows = buildDayPanelRows(vm, a);
    const i = vm.days.findIndex((d) => d.entries.bbt?.[0]?.time?.offset === "-04:00");
    const panel = extractDayPanelView(vm, a, rows, i);
    const bbtRow = panel.rows.find((r) => r.label === "Basal temperature")!;
    expect(bbtRow.timeText ?? bbtRow.items?.[0]?.timeText).toBe(vm.days[i].entries.bbt![0].time!.local);
    const away = vm.days.findIndex((d) => Object.values(d.entries).some((es) => es.some((e) => e.time?.offset === "+01:00")));
    expect(away).toBeGreaterThan(-1);
    // a day whose times all carry another offset says it once, in the day's line; a mixed day says it per time
    const awayPanel = extractDayPanelView(vm, a, rows, away);
    expect(JSON.stringify(awayPanel)).toMatch(/times in UTC\+01:00|\(UTC\+01:00\)/);
  });
  test("timestamped: spotting then flow on one day is one bleeding day at its heaviest, each entry listed in time order", () => {
    const { vm, a } = view(sample("timestamped"));
    const i = vm.days.findIndex((d) => (d.entries.bleeding?.length ?? 0) > 1);
    const d = vm.days[i];
    const flows = d.entries.bleeding!.map((e) => (e.value as any).flow);
    expect(d.bleeding).toBe(true);
    expect(d.flow).toBe(Math.max(...flows));
    const panel = extractDayPanelView(vm, a, buildDayPanelRows(vm, a), i);
    const bleedRow = panel.rows.find((r) => r.label === "Bleeding")!;
    const flowRow = panel.rows.find((r) => r.label === "Flow")!;
    expect(bleedRow.kind).toBe("list");
    expect(flowRow.text).toContain("(the day's heaviest)");
    const times = d.entries.bleeding!.map((e) => e.time!.minutes);
    expect(times).toEqual([...times].sort((x, y) => x - y));
  });
  test("a record without times shows none, and none is invented", () => {
    const { vm } = view(sample("minimal"));
    expect(vm.usualOffset).toBeNull();
    expect(vm.days.every((d) => Object.values(d.entries).every((es) => es.every((e) => e.time == null)))).toBe(true);
  });
});

describe("one, two and five entries a day, for every kind of series", () => {
  /** A model with, on three days in a row, 1, 2 and 5 timed entries of every per-day series it carries (the value it has elsewhere). */
  const withEntries = (name: string) => {
    const m: any = normalize(SAMPLES.find((x) => x.name === name)!.model);
    const sp = datedSpan(m)!;
    const baseDate = addModelDays(sp.start, Math.floor(sp.days / 2));
    const dates = new Set([0, 1, 2].map((j) => addModelDays(baseDate, j)));
    for (const s of perDaySeries(m)) {
      const template = s.entries[0];
      if (!template) continue;
      const target: any[] = s.name === "bbt" || s.name === "skinTemp" ? m[s.name].entries
        : (PER_DAY_SERIES as readonly string[]).includes(s.name) ? m[s.name]
        : m.custom.find((c: any) => ccToKey(c.code) === s.name).entries;
      const kept = target.filter((e: any) => !dates.has(datePart(e.date)));
      [1, 2, 5].forEach((k, j) => {
        const d = addModelDays(baseDate, j);
        for (let n = 0; n < k; n++) {
          kept.push({ ...structuredClone(template), date: `${d}T${String(6 + 3 * n).padStart(2, "0")}:${String(5 * n).padStart(2, "0")}-05:00` });
        }
      });
      if (s.name === "bbt" || s.name === "skinTemp") m[s.name].entries = kept;
      else if ((PER_DAY_SERIES as readonly string[]).includes(s.name)) m[s.name] = kept;
      else m.custom.find((c: any) => ccToKey(c.code) === s.name).entries = kept;
    }
    return { m: normalize(m), baseDate };
  };
  for (const name of ["power-tracker", "vitals-follow-up", "own-vocabulary", "wellness-diary"]) {
    test(`${name}: transform, summary, every chart and the day panel handle 1, 2 and 5 entries`, () => {
      const { m, baseDate } = withEntries(name);
      expect(validate(m).filter((p) => p.level === "error").map((p) => `${p.path} ${p.message}`)).toEqual([]);
      const b = JSON.parse(stringify(toBundle(m)));
      const { vm, a } = view(b);
      const html = renderCycleHtml(b, "test");
      expect(html).not.toMatch(/NaN|undefined|="null"/);
      const rows = buildDayPanelRows(vm, a);
      [1, 2, 5].forEach((k, j) => {
        const i = vm.index(addModelDays(baseDate, j));
        const d = vm.days[i];
        for (const [key, es] of Object.entries(d.entries)) if (key !== "bleeding") expect(es.length, `${key} on day ${j}`).toBe(k);
        const panel = extractDayPanelView(vm, a, rows, i);
        expect(JSON.stringify(panel)).not.toMatch(/NaN|undefined/);
        if (k > 1) expect(panel.rows.filter((r) => r.kind === "list").length).toBeGreaterThan(3);
      });
      expect(a.statements.map((s) => s.text).join(" ")).not.toMatch(/NaN|undefined/);
    });
  }
});
