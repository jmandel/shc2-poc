/**
 * Checks for the findings of the December 2026 review of the viewer (V1–V25), each one a check that
 * would have caught the problem: run on all samples, and on a reduced card (`reduced: true`).
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { stringify, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { OBS as VOBS, key as vkey, SYS as VSYS, textOnlyKey } from "../../core/viewer/vocab.ts";
import { transformBundle } from "../../core/viewer/transform.ts";
import { analyse } from "../../core/viewer/derive.ts";
import { variationLimit } from "../../core/viewer/figo.ts";
import {
  buildDayPanelRows,
  extractCycleSnapshot,
  extractDayPanelView,
  extractEndContext,
} from "../../core/viewer/view-models/cycle-log.ts";
import { cycleLogCard, renderReactCardToView } from "../../components/cards/index.ts";

const bundleOf = (name: string) =>
  JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === name)!.model)));
const page = (b: any, origin: "sample" | "pasted" = "sample") => {
  const vm = transformBundle(b);
  const a = analyse(vm);
  const r = renderReactCardToView(cycleLogCard, {
    source: origin === "pasted" ? { kind: "json", text: "" } : { kind: "sample", name: "test" },
    bundle: b,
    text: "",
    label: "test",
    hasCard: false,
    bundleBytes: JSON.stringify(b).length,
    qrVersion: null,
  });
  return { vm, a, html: r.html };
};
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/\s+/g, " ");
const section = (html: string, id: string) => {
  const m = new RegExp(`<section id="${id}">([\\s\\S]*?)</section>`).exec(html);
  return m ? m[1]! : "";
};

/** power-tracker reduced far down: explicit negatives, flow amounts, and every optional series other
 *  than bleeding, temperatures, tests and intervals omitted, with `reduced: true`. */
function reducedPowerTracker() {
  const m = structuredClone(SAMPLES.find((s) => s.name === "power-tracker")!.model);
  const r: typeof m = {
    reduced: true,
    patient: m.patient,
    source: m.source,
    bleeding: (m.bleeding ?? [])
      .filter((e) => e.value !== "no-bleeding" && e.value !== "flow-none")
      .map((e) => ({ date: e.date, value: "bleeding" as const })),
    bbt: m.bbt,
    pregnancyTest: m.pregnancyTest,
    intervals: m.intervals,
    progesteroneTest: m.progesteroneTest,
    ovulationTest: m.ovulationTest,
  };
  return JSON.parse(stringify(toBundle(r)));
}

describe("V1: a reduced card never says an absent series or flow amount was not tracked or not recorded", () => {
  const b = reducedPowerTracker();
  const { vm, a, html } = page(b);
  test("the card is tagged reduced and lost flow and symptoms", () => {
    expect(vm.reduced).toBe(true);
    expect(vm.days.some((d) => d.flow != null)).toBe(false);
    expect(vm.days.some((d) => d.symptoms.length)).toBe(false);
  });
  test("no sentence on the page says not tracked, not recorded or no entries at all", () => {
    const t = text(html);
    expect(t).not.toMatch(/not tracked/i);
    expect(t).not.toMatch(/not recorded/i);
    expect(t).not.toMatch(/no entries at all/i);
    expect(t).not.toMatch(/Nothing recorded/);
  });
  test("absent series are 'not on this card' and may have been tracked and removed; flow likewise", () => {
    const t = text(html);
    expect(t).toMatch(/Not on this card: [^.]*flow amount[^.]*symptoms/);
    expect(t).toMatch(/may have been tracked and removed/);
    expect(t).toMatch(/Flow amount is not on this card/);
  });
  test("every FIGO finding that is assessed is qualified, and intermenstrual bleeding is 'none on this card'", () => {
    for (const f of a.figo.findings)
      if (!f.value.startsWith("not assessed")) expect(f.note).toMatch(/what the card still holds/);
    expect(a.figo.findings.find((f) => f.parameter === "Intermenstrual bleeding")?.value).not.toBe(
      "none recorded",
    );
  });
  test("the day panel says 'not on this card', never 'not recorded'", () => {
    const rows = buildDayPanelRows(vm, a);
    const panel = extractDayPanelView(vm, a, rows, 100);
    const nrTexts = panel.rows.filter((r) => r.kind === "nr").map((r) => r.nrText);
    expect(nrTexts.length).toBeGreaterThan(0);
    expect(nrTexts.every((t) => t === "not on this card")).toBe(true);
    expect(JSON.stringify(panel)).not.toContain("not recorded");
  });
  test("an unreduced record keeps its wording", () => {
    const t = text(page(bundleOf("calendar-only")).html);
    expect(t).toMatch(/No entries at all for: /);
  });
});

describe("V3: no SVG attribute is undefined, NaN or null, for any sample", () => {
  for (const s of SAMPLES) {
    test(s.name, () => {
      const { html } = page(bundleOf(s.name));
      expect(html).not.toMatch(/="(undefined|NaN|null)"/);
      for (const svgMatch of html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)) {
        const bad = svgMatch[0].match(/="(undefined|NaN|null)"|\bNaN\b|\bundefined\b/);
        expect(bad?.[0] ?? null, s.name).toBeNull();
      }
    });
  }
});

describe("V4: the context at the end of the record comes before any cycle assessment", () => {
  const { a, vm, html } = page(bundleOf("power-tracker"));
  test("power-tracker: pregnancy from Nov 2 and the latest pregnancy test are at the top of the Summary", () => {
    const sum = section(html, "summary");
    const ctx = sum.indexOf("Context at the end of the record");
    expect(ctx).toBeGreaterThan(-1);
    expect(ctx).toBeLessThan(sum.indexOf("FIGO"));
    const ec = extractEndContext(vm, a)!;
    expect(ec).not.toBeNull();
    const ecText = ec.rows.map((r) => `${r.label} ${r.value}`).join(" ");
    expect(ecText).toMatch(/Pregnant, from Nov 2, 2026 to the end of the record/);
    expect(ecText).toMatch(/Latest pregnancy test positive, Nov 27, 2026/);
  });
  test("the 59 days since the last period are said not to be a cycle length, and the findings say what they cover", () => {
    const t = text(section(html, "summary"));
    expect(t).toMatch(
      /Last period began Oct 4, 2026\. A pregnancy is recorded from Nov 2, 2026 to the end of the record, so the 59 days from that period to the end of the window are not a cycle length/,
    );
    expect(t).not.toMatch(/59 days before the end of the window/);
    expect(a.figo.scope).toMatch(
      /These findings cover the 10 counted cycles from .* the time since the last period is not a cycle length/,
    );
  });
  test("a cycle with a pregnancy inside it is not counted", () => {
    const b = bundleOf("minimal");
    b.entry.push({
      fullUrl: `resource:${b.entry.length}`,
      resource: {
        resourceType: "Observation",
        id: String(b.entry.length),
        status: "final",
        code: { coding: [{ system: VSYS.loinc, code: "82810-3" }] },
        effectivePeriod: { start: "2026-05-01", end: "2026-05-20" },
        valueCodeableConcept: { coding: [{ system: VSYS.loinc, code: "LA15173-0" }] },
      },
    });
    const { a } = page(b);
    const c = a.cycles.find((x) => x.pregnancy);
    expect(c?.used).toBe(false);
    expect(c?.suspectWhy).toBe("pregnancy");
  });
});

describe("V5: 'What was recorded' lists every series in the Bundle", () => {
  const O = VOBS;
  const ctx = "Contraception, pregnancy, breastfeeding";
  const BUILTIN: Record<string, string> = {
    [O.bleeding]: "Bleeding (yes/no)",
    [O.flow]: "Flow amount",
    [O.pain]: "Pain score",
    [O.symptom]: "Symptoms",
    [O.bbt]: "Basal temperature",
    [O.mucus]: "Cervical mucus",
    [O.ovulationTest]: "Ovulation (LH) tests",
    [O.pdgTest]: "Progesterone (PdG) tests",
    [O.pregnancyTest]: "Pregnancy tests",
    [O.sex]: "Sexual activity",
    [O.mood]: "Mood",
    [O.energy]: "Energy",
    [O.sleep]: "Sleep duration",
    [O.pill]: "Contraceptive pill log",
    [O.volume]: "Measured menstrual fluid",
    [O.skinTempDeviation]: "Nightly skin temperature",
    [O.skinTempAbsolute]: "Nightly skin temperature",
    [O.contraception]: ctx,
    [O.pregnancy]: ctx,
    [O.lactation]: ctx,
  };
  const SKIP = new Set<string>();
  for (const s of SAMPLES) {
    test(s.name, () => {
      const b = bundleOf(s.name);
      const { vm, html } = page(b);
      const rec = text(section(html, "recorded"));
      const missing: string[] = [];
      for (const e of b.entry) {
        const r = e.resource;
        if (r.resourceType === "MedicationStatement") {
          if (!/Other medications|Contraceptive pill/.test(rec)) missing.push("medications");
          continue;
        }
        if (r.resourceType === "Procedure") {
          if (!/Procedures|Surgery before the window/.test(rec)) missing.push("procedures");
          continue;
        }
        if (r.resourceType === "Condition") {
          if (!rec.includes("Reported conditions")) missing.push("conditions");
          continue;
        }
        if (r.resourceType !== "Observation") continue;
        const c = r.code?.coding?.[0];
        const k = c ? vkey(c.system, c.code) : textOnlyKey(r.code?.text ?? "");
        if (SKIP.has(k)) continue;
        const series = vm.otherSeries.find((x) => x.key === k);
        const label =
          BUILTIN[k] ??
          series?.label ??
          (c && vm.answers.some((x) => x.code === c.code) ? "Screening answers" : null);
        if (!label || !rec.includes(label)) missing.push(`${k} (${label ?? "no label"})`);
      }
      expect([...new Set(missing)]).toEqual([]);
    });
  }
  test("vitals-follow-up: blood pressure, heart rate and weight are in the list", () => {
    const rec = text(section(page(bundleOf("vitals-follow-up")).html, "recorded"));
    for (const l of ["Blood pressure", "Heart rate", "Body weight"])
      expect(rec).toMatch(new RegExp(`${l}[^·]*· \\d+ days`, "i"));
  });
});

describe("V11, V12, V15, V23: wording", () => {
  test("V11: medication counts say what each number counts", () => {
    const t = text(section(page(bundleOf("smart-cup-hmb")).html, "meds"));
    expect(t).toMatch(/taken \d+ days \(\d+ of them during periods\)/);
    expect(t).not.toMatch(/recorded as not taken \d+ \(/);
  });
  test("V12: near-empty's one period is not assessed", () => {
    const { a } = page(bundleOf("near-empty"));
    for (const f of a.figo.findings) expect(f.value).toMatch(/^not assessed|^absent/);
    expect(a.figo.findings.find((f) => f.parameter === "Duration")?.value).toBe(
      "not assessed (1 period; 3 needed)",
    );
  });
  test("V12: every sample's assessed findings rest on at least 3 cycles or periods", () => {
    for (const s of SAMPLES)
      for (const f of page(bundleOf(s.name)).a.figo.findings) {
        if (/^not assessed|^absent/.test(f.value)) continue;
        const examined = /of (\d+)$/.exec(f.evidence)?.[1] ?? /^(\d+)/.exec(f.evidence)?.[1] ?? "0";
        expect(+examined, `${s.name} ${f.parameter}: ${f.evidence}`).toBeGreaterThanOrEqual(3);
      }
  });
  test("V15: a birth year that fixes the age band gives that band; with no age the bands are spelled out", () => {
    expect(variationLimit(null, [30, 31]).text).toBe(
      "7 days or less at age 26–41 (the birth year gives age 30 or 31)",
    );
    expect(variationLimit(null).text).toBe(
      "7 days or less at age 26–41, 9 days or less at age 18–25 and 42–45",
    );
    const reg = page(bundleOf("calendar-only")).a.figo.findings.find(
      (f) => f.parameter === "Regularity",
    )!;
    expect(reg.value).not.toMatch(/depending on age/);
    expect(reg.value).toMatch(/at age 26–41 \(the birth year gives age 30 or 31\)/);
  });
  test("V23: no '1 temperatures', '1 cycles' or '1 nights'", () => {
    for (const s of SAMPLES) {
      const { html } = page(bundleOf(s.name));
      expect(text(html)).not.toMatch(/\b1 (temperatures|cycles|nights|days|periods|tests|episodes)\b/);
    }
  });
  test("V22: a pasted Bundle's identity is 'as given in the Bundle'", () => {
    const html = page(bundleOf("copper-iud"), "pasted").html;
    expect(html).toContain("As given in the Bundle");
    expect(html).not.toContain("As entered in the app");
  });
});

describe("V6: the jump list names only the sections the record has", () => {
  for (const name of ["power-tracker", "near-empty", "vitals-follow-up"]) {
    test(name, () => {
      const { html } = page(bundleOf(name));
      const nav = /<nav class="jump"[\s\S]*?<\/nav>/.exec(html)![0];
      const ids = [...nav.matchAll(/data-jump="([^"]+)"/g)].map((m) => m[1]);
      for (const id of ids) expect(html).toContain(`<section id="${id}">`);
      const sections = [...html.matchAll(/<section id="([^"]+)"><h2>/g)].map((m) => m[1]);
      expect(ids).toEqual(sections);
    });
  }
});

describe("V10: the day panel's rows", () => {
  test("bleeding and flow first, then the most often filled; the same rows on every day", () => {
    for (const s of SAMPLES) {
      const { vm, a } = page(bundleOf(s.name));
      const rows = buildDayPanelRows(vm, a);
      expect(rows[0]!.label).toBe("Bleeding");
      if (rows.some((r) => r.label === "Flow")) expect(rows[1]!.label).toBe("Flow");
      const filled = rows
        .slice(rows.some((r) => r.label === "Flow") ? 2 : 1)
        .map((r) => vm.days.filter((d, i) => r.value(d, i) != null).length);
      expect(filled).toEqual([...filled].sort((x, y) => y - x));
      const pFirst = extractDayPanelView(vm, a, rows, 0);
      const pLast = extractDayPanelView(vm, a, rows, vm.days.length - 1);
      expect(pFirst.rows.length).toBe(pLast.rows.length);
    }
  });

  test("copper-iud KPI snapshot reports actual menstrual periods (13) matching the day panel, not total bleeding+spotting episodes (22)", () => {
    const { vm, a } = page(bundleOf("copper-iud"));
    const snap = extractCycleSnapshot(vm, a);
    expect(a.periods.length).toBe(13);
    expect(a.episodes.length).toBe(22);
    expect(snap.episodeLabel).toBe("Periods");
    expect(snap.episodeCount).toBe(13);
    expect(snap.episodeSub).toContain("+9 spotting");
  });
});
