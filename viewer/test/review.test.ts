/**
 * Checks for the findings of the December 2026 review of the viewer (V1–V25), each one a check that
 * would have caught the problem: run on all fourteen samples, and on a reduced card made the way the
 * fit page makes one (plan.ts apply + toBundle).
 */
import { describe, expect, test } from "bun:test";
import { SAMPLES } from "../../codecs/cycle-year/sample.ts";
import { stringify, toBundle } from "../../codecs/cycle-year/to-bundle.ts";
import { apply } from "../../codecs/cycle-year/lift/plan.ts";
import { presentParts, type Step } from "../../codecs/cycle-year/lift/steps.ts";
import { OBS as VOBS, key as vkey, SYS as VSYS } from "../src/vocab.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { renderRecord, endContext } from "../src/render.ts";
import { dayBody, rowsFor } from "../src/daypanel.ts";
import { variationLimit } from "../src/figo.ts";

const bundleOf = (name: string) => JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === name)!.model)));
const page = (b: any, origin: "sample" | "pasted" = "sample") => {
  const vm = transformBundle(b);
  const a = analyse(vm);
  const r = renderRecord(vm, a, "test", { origin });
  return { vm, a, html: r.html, charts: r.charts };
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const section = (html: string, id: string) => { const m = new RegExp(`<section id="${id}">([\\s\\S]*?)</section>`).exec(html); return m ? m[1] : ""; };

/** power-tracker reduced far down: explicit negatives and every part but bleeding, temperatures, tests and
 *  intervals left out by the planner's steps, and (as another sender might) the flow amounts not sent. */
function reducedPowerTracker() {
  const m = SAMPLES.find((s) => s.name === "power-tracker")!.model;
  const keep = new Set(["bleeding", "bbt", "pregnancyTest", "intervals", "progesteroneTest", "ovulationTest"]);
  const steps: Step[] = [
    { kind: "negatives", scope: "bleeding" },
    ...presentParts(m).filter((p) => !keep.has(p)).map((p) => ({ kind: "omit", scope: p }) as Step),
  ];
  const r = apply(m, steps);
  r.bleeding = r.bleeding.map((v) => (v == null ? v : "bleeding")) as typeof r.bleeding;
  const b = JSON.parse(stringify(toBundle(r)));
  return b;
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
    for (const f of a.figo.findings) if (!f.value.startsWith("not assessed")) expect(f.note).toMatch(/what the card still holds/);
    expect(a.figo.findings.find((f) => f.parameter === "Intermenstrual bleeding")?.value).not.toBe("none recorded");
  });
  test("the day panel says 'not on this card', never 'not recorded'", () => {
    const rows = rowsFor(vm, a);
    const body = dayBody(vm, a, rows, 100);
    expect(body).toContain("not on this card");
    expect(body).not.toContain("not recorded");
  });
  test("an unreduced record keeps its wording", () => {
    const t = text(page(bundleOf("calendar-only")).html);
    expect(t).toMatch(/No entries at all for: /);
  });
});

describe("V3: no SVG attribute is undefined, NaN or null, for any sample, at three widths", () => {
  for (const s of SAMPLES) {
    test(s.name, () => {
      const { charts, html } = page(bundleOf(s.name));
      for (const w of [320, 396, 1000]) for (const fs of [16, 21]) for (const c of charts) {
        const svg = c.draw(w, fs);
        const bad = svg.match(/="(undefined|NaN|null)"|NaN|undefined/);
        expect(bad?.[0] ?? null, `${c.id} at ${w}px/${fs}px`).toBeNull();
      }
      expect(html).not.toMatch(/="(undefined|NaN|null)"/);
    });
  }
  test("the inferred-no-bleeding state is drawn as the grid draws it, never black", () => {
    const { charts, vm } = page(bundleOf("power-tracker"));
    expect(vm.days.some((d) => d.bleedInferred)).toBe(true);
    const all = charts.filter((c) => c.id.startsWith("fc")).map((c) => c.draw(400, 16)).join("");
    expect(all).toContain('fill="#eef1f4"');
  });
});

describe("V4: the context at the end of the record comes before any cycle assessment", () => {
  const { a, vm, html } = page(bundleOf("power-tracker"));
  test("power-tracker: pregnancy from Nov 2 and the latest pregnancy test are at the top of the Summary", () => {
    const sum = section(html, "summary");
    const ctx = sum.indexOf("Context at the end of the record");
    expect(ctx).toBeGreaterThan(-1);
    expect(ctx).toBeLessThan(sum.indexOf("FIGO"));
    expect(text(endContext(vm, a))).toMatch(/Pregnant, from Nov 2, 2026 to the end of the record/);
    expect(text(endContext(vm, a))).toMatch(/Latest pregnancy test positive, Nov 27, 2026/);
  });
  test("the 58 days since the last period are said not to be a cycle length, and the findings say what they cover", () => {
    const t = text(sum());
    expect(t).toMatch(/Last period began Oct 4, 2026\. A pregnancy is recorded from Nov 2, 2026 to the end of the record, so the 58 days from that period to the end of the window are not a cycle length/);
    expect(t).not.toMatch(/58 days before the end of the window/);
    expect(a.figo.scope).toMatch(/These findings cover the 10 counted cycles from .* the time since the last period is not a cycle length/);
    function sum() { return section(html, "summary"); }
  });
  test("a cycle with a pregnancy inside it is not counted", () => {
    const b = bundleOf("minimal");
    b.entry.push({ fullUrl: "resource:preg", resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: VSYS.loinc, code: "82810-3" }] }, effectivePeriod: { start: "2026-05-01", end: "2026-05-20" }, valueCodeableConcept: { coding: [{ system: VSYS.loinc, code: "LA15173-0" }] } } });
    const { a } = page(b);
    const c = a.cycles.find((x) => x.pregnancy);
    expect(c?.used).toBe(false);
    expect(c?.suspectWhy).toBe("pregnancy");
  });
});

describe("V5: 'What was recorded' lists every series in the Bundle", () => {
  // the label "What was recorded" gives each built-in series, from its Observation code
  const O = VOBS;
  const ctx = "Contraception, pregnancy, breastfeeding";
  const BUILTIN: Record<string, string> = {
    [O.bleeding]: "Bleeding (yes/no)", [O.flow]: "Flow amount", [O.pain]: "Pain score", [O.symptom]: "Symptoms", [O.bbt]: "Basal temperature",
    [O.mucus]: "Cervical mucus", [O.ovulationTest]: "Ovulation (LH) tests", [O.pdgTest]: "Progesterone (PdG) tests", [O.pregnancyTest]: "Pregnancy tests",
    [O.sex]: "Sexual activity", [O.mood]: "Mood", [O.energy]: "Energy", [O.sleep]: "Sleep duration", [O.pill]: "Contraceptive pill log",
    [O.volume]: "Measured menstrual fluid", [O.skinTempDeviation]: "Nightly skin temperature", [O.skinTempAbsolute]: "Nightly skin temperature",
    [O.contraception]: ctx, [O.pregnancy]: ctx, [O.lactation]: ctx, [O.coverage]: "Logging-completeness statements",
  };
  const SKIP = new Set([O.window]);
  for (const s of SAMPLES) {
    test(s.name, () => {
      const b = bundleOf(s.name);
      const { vm, html } = page(b);
      const rec = text(section(html, "recorded"));
      const missing: string[] = [];
      for (const e of b.entry) {
        const r = e.resource;
        if (r.resourceType === "MedicationStatement") { if (!/Other medications|Contraceptive pill/.test(rec)) missing.push("medications"); continue; }
        if (r.resourceType === "Procedure") { if (!/Procedures|Surgery before the window/.test(rec)) missing.push("procedures"); continue; }
        if (r.resourceType === "Condition") { if (!rec.includes("Reported conditions")) missing.push("conditions"); continue; }
        if (r.resourceType !== "Observation") continue;
        const c = r.code.coding[0], k = vkey(c.system, c.code);
        if (SKIP.has(k)) continue;
        const series = vm.otherSeries.find((x) => x.key === k);
        const label = BUILTIN[k] ?? series?.label ?? (vm.answers.some((x) => x.code === c.code) ? "Screening answers" : null);
        if (!label || !rec.includes(label)) missing.push(`${k} (${label ?? "no label"})`);
      }
      expect([...new Set(missing)]).toEqual([]);
    });
  }
  test("vitals-follow-up: blood pressure, heart rate and weight are in the list", () => {
    const rec = text(section(page(bundleOf("vitals-follow-up")).html, "recorded"));
    for (const l of ["Blood pressure", "Heart rate", "Body weight"]) expect(rec).toMatch(new RegExp(`${l}[^·]*· \\d+ days`, "i"));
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
    expect(a.figo.findings.find((f) => f.parameter === "Duration")?.value).toBe("not assessed (1 period; 3 needed)");
  });
  test("V12: every sample's assessed findings rest on at least 3 cycles or periods", () => {
    for (const s of SAMPLES) for (const f of page(bundleOf(s.name)).a.figo.findings) {
      if (/^not assessed|^absent/.test(f.value)) continue;
      // the cycles or periods examined: "10 cycles", "11 periods", "2 spotting episodes in 2 cycles of 9"
      const examined = /of (\d+)$/.exec(f.evidence)?.[1] ?? /^(\d+)/.exec(f.evidence)?.[1] ?? "0";
      expect(+examined, `${s.name} ${f.parameter}: ${f.evidence}`).toBeGreaterThanOrEqual(3);
    }
  });
  test("V15: a birth year that fixes the age band gives that band; with no age the bands are spelled out", () => {
    expect(variationLimit(null, [30, 31]).text).toBe("7 days or less at age 26–41 (the birth year gives age 30 or 31)");
    expect(variationLimit(null).text).toBe("7 days or less at age 26–41, 9 days or less at age 18–25 and 42–45");
    const reg = page(bundleOf("calendar-only")).a.figo.findings.find((f) => f.parameter === "Regularity")!;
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
      const rows = rowsFor(vm, a);
      expect(rows[0].label).toBe("Bleeding");
      if (rows.some((r) => r.label === "Flow")) expect(rows[1].label).toBe("Flow");
      const filled = rows.slice(rows.some((r) => r.label === "Flow") ? 2 : 1).map((r) => vm.days.filter((d, i) => r.value(d, i) != null).length);
      expect(filled).toEqual([...filled].sort((x, y) => y - x));
      const count = (i: number) => (dayBody(vm, a, rows, i).match(/<dt>/g) ?? []).length;
      expect(count(0)).toBe(count(vm.days.length - 1));
    }
  });
});
