/**
 * Repeats and disagreements (MODEL.md §8): the hand-made record in site/shared/repeats-record.ts, through the
 * codec (model → card → Bundle). Every entry in the Bundle is drawn or listed: nothing is merged, deduplicated
 * or resolved silently in favour of one entry.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, datedSpan, normalize } from "../../codecs/cycle-log/model-lib.ts";
import { stringifyCardContents } from "../../codecs/cycle-log/to-bundle.ts";
import { encodeCodec, runCodec } from "../../src/host.ts";
import { REPEAT_DAYS, REPEAT_START, repeatsModel } from "../../site/shared/repeats-record.ts";
import { transformBundle } from "../../web/core/viewer/transform.ts";
import { analyse } from "../../web/core/viewer/derive.ts";
import { buildDayPanelRows, extractDayPanelView } from "../../web/core/viewer/view-models/cycle-log.ts";
import { cycleLogCard, renderReactCardToView } from "../../web/components/cards/index.ts";

const codec = await WebAssembly.compile(
  new Uint8Array(readFileSync(join(import.meta.dir, "../../codecs/cycle-log/cycle-log.wasm"))),
);
const model = normalize(repeatsModel());
const enc = await encodeCodec(codec, stringifyCardContents(model));
const bundle = (await runCodec(codec, enc.bytes)).bundle;
const vm = transformBundle(bundle);
const a = analyse(vm);
const rows = buildDayPanelRows(vm, a);
const { html } = renderReactCardToView(cycleLogCard, {
  source: { kind: "sample", name: "repeats" },
  bundle,
  text: "",
  label: "test",
  hasCard: false,
  bundleBytes: JSON.stringify(bundle).length,
  qrVersion: null,
});
const strip = (s: string) =>
  s.replace(/<[^>]+>/g, " ").replace(/&#39;|&#x27;/g, "'").replace(/\s+/g, " ");

/** Bundle facts of one kind on one day. */
const date = (d: number) => addDays(REPEAT_START, d);
const span = datedSpan(model)!;
const factsOn = (d: number, pick: (r: any) => boolean) =>
  bundle.entry
    .map((e: any) => e.resource)
    .filter((r: any) => String(r.effectiveDateTime ?? "").startsWith(date(d)) && pick(r)).length;
const code = (r: any) => r.code?.coding?.[0]?.code;
const KINDS: [string, (r: any) => boolean][] = [
  ["bleeding", (r) => code(r) === "menstrual-bleeding"],
  ["pain", (r) => code(r) === "72514-3"],
  ["symptoms", (r) => code(r) === "symptom"],
  ["bbt", (r) => code(r) === "basal-body-temperature"],
  ["meds", (r) => r.resourceType === "MedicationStatement"],
  ["http://loinc.org|85354-9", (r) => code(r) === "85354-9"],
];
const LABELS: Record<string, string> = {
  bleeding: "Bleeding",
  pain: "Pain, 0–10",
  symptoms: "Symptoms",
  bbt: "Basal temperature",
  meds: "Medications",
  "http://loinc.org|85354-9": "Blood pressure",
};

/** Count entries listed in the pure DayPanelViewData for a row label (0 for nr, 1 for single, items.length for list). */
function listedCount(panel: ReturnType<typeof extractDayPanelView>, label: string): number {
  const row = panel.rows.find((r) => r.label === label);
  if (!row || row.kind === "nr") return 0;
  return row.kind === "list" ? (row.items?.length ?? 0) : 1;
}

describe("a record whose entries repeat and disagree, through the codec", () => {
  test("every entry in the Bundle is an entry of its day, and the day panel lists each one", () => {
    for (let d = 1; d <= span.days; d++) {
      const idx = vm.index(date(d));
      const day = vm.days[idx]!;
      const panel = extractDayPanelView(vm, a, rows, idx);
      for (const [k, pick] of KINDS) {
        const n = factsOn(d, pick);
        expect(day.entries[k]?.length ?? 0, `${k} on day ${d}`).toBe(n);
        // a set series' distinct untimed items are one value in the panel; everything else is one line per entry
        const distinctSet =
          (k === "symptoms" || k === "meds") &&
          n > 1 &&
          new Set(day.entries[k]!.map((e) => e.text)).size === n &&
          day.entries[k]!.every((e) => !e.time);
        if (n) expect(listedCount(panel, LABELS[k]!), `${k} lines on day ${d}`).toBe(distinctSet ? 1 : n);
      }
    }
  });

  test("bleeding entries that disagree: a bleeding day, marked, said in the panel with each entry, and counted", () => {
    const i = vm.index(date(REPEAT_DAYS.untimedDisagrees));
    const d = vm.days[i]!;
    expect(d.bleeding).toBe(true);
    expect(d.bleedDisagree).toBe(true);
    const panel = extractDayPanelView(vm, a, rows, i);
    const bleedRow = panel.rows.find((r) => r.label === "Bleeding")!;
    expect(bleedRow.kind).toBe("list");
    expect(bleedRow.disagree).toBe(true);
    expect(bleedRow.items).toEqual([
      { text: "No (recorded)", timeText: undefined, noTime: true },
      { text: "Spotting", timeText: "08:00", noTime: false },
    ]);
    expect(html).toMatch(new RegExp(`class="c [^"]*disagree[^"]*"[^>]*data-i="${i}"`));
    expect(strip(html)).toContain("1 day whose entries disagree (counted as bleeding)");
  });

  test("two states at one time: the heaviest is the day's flow, both are listed; identical entries are listed as often as recorded", () => {
    const i4 = vm.index(date(REPEAT_DAYS.sameTime));
    const d4 = vm.days[i4]!;
    expect(d4.flow).toBe(4);
    const p4 = extractDayPanelView(vm, a, rows, i4);
    const bleed4 = p4.rows.find((r) => r.label === "Bleeding")!;
    expect(bleed4.items?.map((x) => `${x.text} at ${x.timeText}`).join(" ")).toBe(
      "Light at 09:00 Heavy at 09:00",
    );
    const pain4 = p4.rows.find((r) => r.label === "Pain, 0–10")!;
    expect(pain4.items?.filter((x) => x.text === "5").length).toBe(2);

    const i5 = vm.index(date(REPEAT_DAYS.identical));
    const d5 = vm.days[i5]!;
    expect(d5.entries.bleeding!.length).toBe(2);
    const p5 = extractDayPanelView(vm, a, rows, i5);
    const bleed5 = p5.rows.find((r) => r.label === "Bleeding")!;
    expect(bleed5.items?.filter((x) => x.text === "Moderate").length).toBe(2);
  });

  test("a medication taken and not taken at one time is counted both ways, and said so; both statements of a condition are shown", () => {
    const t = strip(html);
    expect(t).toMatch(/1 day recorded both ways, taken and not taken, counted in both/);
    expect(t).toMatch(
      /Polycystic ovary syndrome[^;]*, active; Polycystic ovary syndrome[^;]*, resolved|, active[^.]*, resolved/,
    );
    expect(a.answers.length).toBe(2);
  });

  test("charts draw every reading: two readings on a day are two marks; the extra temperature readings are hollow marks", () => {
    for (const d of [REPEAT_DAYS.sameTime, REPEAT_DAYS.identical]) {
      const i = vm.index(date(d));
      expect(
        html.match(new RegExp(`<g data-i="${i}" stroke=`, "g"))?.length,
        `blood pressure bars on day ${d}`,
      ).toBe(2);
    }
    expect(html.match(/fill="#fff" stroke="/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(html).not.toMatch(/NaN|undefined/);
  });

  test("summaries count entries, not days", () => {
    const t = strip(html);
    expect(t).toMatch(/Pain score 0–10 · 4 entries on 2 days/);
    expect(t).toMatch(/Blood pressure · 5 readings on 3 days/);
  });
});
