/**
 * Repeats and disagreements (MODEL.md §8): the hand-made record in site/shared/repeats-record.ts, through the
 * codec (model → card → Bundle). Every entry in the Bundle is drawn or listed: nothing is merged, deduplicated
 * or resolved silently in favour of one entry.
 */
import { describe, expect, test } from "bun:test";
import { addDays, normalize } from "../../codecs/cycle-year/model.ts";
import { decodeCard, encodeModel, load } from "../../codecs/cycle-year/codec-host.ts";
import { REPEAT_DAYS, repeatsModel } from "../../site/shared/repeats-record.ts";
import { transformBundle } from "../src/transform.ts";
import { analyse } from "../src/derive.ts";
import { renderRecord } from "../src/render.ts";
import { dayBody, rowsFor } from "../src/daypanel.ts";

const codec = await load();
const model = normalize(repeatsModel());
const enc = encodeModel(codec, JSON.stringify(model));
if (enc.status !== 0) throw new Error(`the codec refused the record: ${enc.text}`);
const bundle = JSON.parse(decodeCard(codec, enc.bytes).text);
const vm = transformBundle(bundle);
const a = analyse(vm);
const rows = rowsFor(vm, a);
const { html, charts } = renderRecord(vm, a, "test");
const drawn = charts.map((c) => c.draw(1200, 16)).join("");
const strip = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ");

/** Bundle facts of one kind on one day. */
const date = (d: number) => addDays(model.start, d);
const factsOn = (d: number, pick: (r: any) => boolean) => bundle.entry.map((e: any) => e.resource).filter((r: any) => String(r.effectiveDateTime ?? "").startsWith(date(d)) && pick(r)).length;
const code = (r: any) => r.code?.coding?.[0]?.code;
const KINDS: [string, (r: any) => boolean][] = [
  ["bleeding", (r) => code(r) === "menstrual-bleeding"],
  ["pain", (r) => code(r) === "72514-3"],
  ["symptoms", (r) => code(r) === "symptom"],
  ["bbt", (r) => code(r) === "basal-body-temperature"],
  ["meds", (r) => r.resourceType === "MedicationStatement"],
  ["http://loinc.org|85354-9", (r) => code(r) === "85354-9"],
];
/** The entries the day panel lists for a row, or 1 when it shows one value. */
const listed = (panel: string, label: string) => {
  const row = new RegExp(`<dt>${label.replace(/[()]/g, "\\$&")}</dt>(<dd[^>]*>[\\s\\S]*?</dd>)`).exec(panel)?.[1] ?? "";
  if (!row || /class="nr"/.test(row)) return 0;
  const li = row.match(/<li>/g)?.length ?? 0;
  return li || 1;
};
const LABELS: Record<string, string> = { bleeding: "Bleeding", pain: "Pain, 0–10", symptoms: "Symptoms", bbt: "Basal temperature", meds: "Medications", "http://loinc.org|85354-9": "Blood pressure" };

describe("a record whose entries repeat and disagree, through the codec", () => {
  test("every entry in the Bundle is an entry of its day, and the day panel lists each one", () => {
    for (let d = 0; d < model.days; d++) {
      const day = vm.days[vm.index(date(d))]!;
      const panel = dayBody(vm, a, rows, vm.index(date(d)));
      for (const [k, pick] of KINDS) {
        const n = factsOn(d, pick);
        expect(day.entries[k]?.length ?? 0, `${k} on day ${d}`).toBe(n);
        // a set series' distinct untimed items are one value in the panel; everything else is one line per entry
        const distinctSet = (k === "symptoms" || k === "meds") && n > 1 && new Set(day.entries[k]!.map((e) => e.text)).size === n && day.entries[k]!.every((e) => !e.time);
        if (n) expect(listed(panel, LABELS[k]!), `${k} lines on day ${d}`).toBe(distinctSet ? 1 : n);
      }
    }
  });

  test("bleeding entries that disagree: a bleeding day, marked, said in the panel with each entry, and counted", () => {
    const i = vm.index(date(REPEAT_DAYS.untimedDisagrees));
    const d = vm.days[i]!;
    expect(d.bleeding).toBe(true);
    expect(d.bleedDisagree).toBe(true);
    expect(d.bleedInferred).toBe(false);
    const panel = strip(dayBody(vm, a, rows, i));
    expect(panel).toContain("Entries for this day disagree:");
    expect(panel).toMatch(/No \(recorded\) \(no time\)/);
    expect(panel).toMatch(/Spotting at 08:00/);
    expect(html).toMatch(new RegExp(`class="c [^"]*disagree[^"]*" data-i="${i}"`));
    expect(strip(html)).toContain("1 day whose entries disagree (counted as bleeding)");
    // "no bleeding" is inferred from the complete-log statement only on days with no bleeding entry at all
    expect(vm.days.filter((x) => x.bleedInferred).every((x) => !(x.entries.bleeding?.length))).toBe(true);
    expect(vm.days.some((x) => x.bleedInferred)).toBe(true);
  });

  test("two states at one time: the heaviest is the day's flow, both are listed; identical entries are listed as often as recorded", () => {
    const d4 = vm.days[vm.index(date(REPEAT_DAYS.sameTime))]!;
    expect(d4.flow).toBe(4);
    const p4 = dayBody(vm, a, rows, vm.index(date(REPEAT_DAYS.sameTime)));
    expect(strip(p4)).toMatch(/Light at 09:00 Heavy at 09:00/);
    expect(p4.match(/<li>5<\/li>/g)?.length).toBe(2); // two pain scores of 5
    const d5 = vm.days[vm.index(date(REPEAT_DAYS.identical))]!;
    expect(d5.entries.bleeding!.length).toBe(2);
    expect(dayBody(vm, a, rows, vm.index(date(REPEAT_DAYS.identical))).match(/<li>Moderate<\/li>/g)?.length).toBe(2);
  });

  test("a medication taken and not taken at one time is counted both ways, and said so; both statements of a condition are shown", () => {
    const t = strip(html);
    expect(t).toMatch(/1 day recorded both ways, taken and not taken, counted in both/);
    expect(t).toMatch(/Polycystic ovary syndrome[^;]*, active; Polycystic ovary syndrome[^;]*, resolved|, active[^.]*, resolved/);
    expect(a.answers.length).toBe(2);
  });

  test("charts draw every reading: two readings on a day are two marks; the extra temperature readings are hollow marks", () => {
    for (const d of [REPEAT_DAYS.sameTime, REPEAT_DAYS.identical]) {
      const i = vm.index(date(d));
      expect(drawn.match(new RegExp(`<g data-i="${i}" stroke=`, "g"))?.length, `blood pressure bars on day ${d}`).toBe(2);
    }
    expect(drawn.match(/fill="#fff" stroke="/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(drawn).not.toMatch(/NaN|undefined/);
  });

  test("summaries count entries, not days", () => {
    const t = strip(html);
    expect(t).toMatch(/Pain score 0–10 · 4 entries on 2 days/);
    expect(t).toMatch(/Blood pressure · 5 readings on 3 days/);
  });
});
