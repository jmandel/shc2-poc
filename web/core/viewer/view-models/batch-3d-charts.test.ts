import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toBundle } from "../../../../codecs/cycle-log/to-bundle.ts";
import { cycleLogCard } from "../../../components/cards/CycleLogCard.tsx";
import { dentalChartCard } from "../../../components/cards/DentalChartCard.tsx";
import { geneticPedigreeCard } from "../../../components/cards/GeneticPedigreeCard.tsx";
import { growthChartCard } from "../../../components/cards/GrowthChartCard.tsx";
import { analyse } from "../derive.ts";
import type { RenderContext } from "../renderers.ts";
import { transformBundle } from "../transform.ts";
import {
  buildDayPanelRows,
  extractCycleSnapshot,
  extractDayPanelView,
  extractMonthCalendar,
  stepDayByKey,
} from "./cycle-log.ts";
import { extractDentalChartViewModel, scoreDentalChart } from "./dental-chart.ts";
import { extractGeneticPedigreeViewModel, scoreGeneticPedigree } from "./genetic-pedigree.ts";
import { extractGrowthChartViewModel, scoreGrowthChart } from "./growth-chart.ts";

const ROOT = join(import.meta.dir, "../../../..");

function loadJson(relPath: string): any {
  const parsed = JSON.parse(readFileSync(join(ROOT, relPath), "utf8"));
  return parsed?.bundle?.resourceType === "Bundle" ? parsed.bundle : parsed;
}

function makeCtx(bundle: any, codecName?: string): RenderContext {
  const text = JSON.stringify(bundle);
  return {
    source: { kind: "json", text },
    bundle,
    text,
    codecName,
    label: "Test FHIR Bundle",
    hasCard: true,
    cardBytes: 980,
    bundleBytes: new TextEncoder().encode(text).length,
    qrVersion: 22,
  };
}

describe("Batch 3D — Genetic Pedigree ViewModel & Card", () => {
  const brcaBundle = loadJson("codecs/genetic-pedigree/examples/brca1-hboc-3gen.json");
  const lynchBundle = loadJson("codecs/genetic-pedigree/examples/lynch-syndrome-4gen.json");
  const trioBundle = loadJson("codecs/genetic-pedigree/examples/minimal-nuclear-trio.json");

  test("scoreGeneticPedigree matches pedigree bundles and rejects unrelated bundles", () => {
    expect(scoreGeneticPedigree(brcaBundle)).toBe(100);
    expect(scoreGeneticPedigree(lynchBundle)).toBe(100);
    expect(scoreGeneticPedigree(trioBundle)).toBe(100);
    expect(scoreGeneticPedigree({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extractGeneticPedigreeViewModel computes layout coordinates, edges, variants, and catalog", () => {
    const vm = extractGeneticPedigreeViewModel(brcaBundle);
    expect(vm.members.length).toBe(18);
    expect(vm.genCount).toBe(4);
    expect(vm.conditionCatalog.length).toBeGreaterThan(0);
    expect(vm.pathVars.length).toBeGreaterThan(0);
    expect(vm.layout.width).toBeGreaterThanOrEqual(460);
    expect(vm.layout.height).toBeGreaterThanOrEqual(200);
    expect(vm.layout.nodes.length).toBe(vm.members.length);
    expect(vm.layout.lines.length).toBeGreaterThan(0);
    expect(vm.layout.genRails.length).toBe(vm.genCount);
    expect(vm.memberRows.length).toBe(vm.members.length);

    const lynchVm = extractGeneticPedigreeViewModel(lynchBundle);
    expect(lynchVm.genCount).toBeGreaterThanOrEqual(4);
    expect(lynchVm.layout.nodes.length).toBe(lynchVm.members.length);
  });

  test("GeneticPedigreeCard renders declarative SVG and clinical tables via renderToStaticMarkup", () => {
    const ctx = makeCtx(brcaBundle, "genetic-pedigree");
    const html = renderToStaticMarkup(
      createElement(geneticPedigreeCard.Component, {
        ctx,
        recActions: createElement("span", null, "Actions"),
        afterHeader: null,
      }),
    );
    expect(geneticPedigreeCard.id).toBe("genetic-pedigree");
    expect(geneticPedigreeCard.hasDayPanel).toBe(false);
    expect(geneticPedigreeCard.downloadName(ctx)).toBe("genetic-pedigree.fhir.json");
    expect(geneticPedigreeCard.shareCaption?.(ctx).filename).toBe("genetic-pedigree-qr.png");
    expect(html).toContain('id="summary"');
    expect(html).toContain('id="ped-tree"');
    expect(html).toContain('id="ped-members"');
    expect(html).toContain("<svg");
    expect(html).toContain("NSGC Family Pedigree Diagram");
    expect(html).toContain("HEREDITARY PATHOGENIC VARIANT IDENTIFIED");
    expect(html).toContain("QR card size");
  });
});

describe("Batch 3D — Pediatric Growth Chart ViewModel & Card", () => {
  const fullBundle = loadJson("codecs/growth-chart/examples/full-childhood-0-to-18y.json");
  const pretermBundle = loadJson("codecs/growth-chart/examples/preterm-catchup-0-to-3y.json");
  const endocrineBundle = loadJson("codecs/growth-chart/examples/short-stature-endocrine-workup.json");

  test("scoreGrowthChart matches growth bundles and excludes unrelated bundles", () => {
    expect(scoreGrowthChart(fullBundle)).toBe(100);
    expect(scoreGrowthChart(pretermBundle)).toBe(100);
    expect(scoreGrowthChart(endocrineBundle)).toBe(100);
    expect(scoreGrowthChart({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extractGrowthChartViewModel computes WHO/CDC curves, preterm correction, and derived BMI", () => {
    const fullVm = extractGrowthChartViewModel(fullBundle);
    expect(fullVm.visits.length).toBeGreaterThanOrEqual(5);
    expect(fullVm.curves.length).toBeGreaterThanOrEqual(2);
    expect(fullVm.latestHeight).not.toBeNull();
    expect(fullVm.latestWeight).not.toBeNull();
    expect(fullVm.curves[0]!.p50Path).toContain("M");
    expect(fullVm.curves[0]!.patientDots.length).toBeGreaterThan(0);

    const pretermVm = extractGrowthChartViewModel(pretermBundle);
    expect(pretermVm.isPreterm).toBe(true);
    expect(pretermVm.pretermOffsetMo).toBeGreaterThan(0);
    expect(pretermVm.curves.some((c) => c.correctedPath != null)).toBe(true);

    const endoVm = extractGrowthChartViewModel(endocrineBundle);
    expect(endoVm.midParentalHeightCm).not.toBeNull();
    expect(endoVm.latestBoneAge).not.toBeNull();
  });

  test("GrowthChartCard renders declarative WHO/CDC SVG charts via renderToStaticMarkup", () => {
    const ctx = makeCtx(pretermBundle, "growth-chart");
    const html = renderToStaticMarkup(
      createElement(growthChartCard.Component, {
        ctx,
        recActions: createElement("span", null, "Actions"),
        afterHeader: null,
      }),
    );
    expect(growthChartCard.id).toBe("growth-chart");
    expect(growthChartCard.hasDayPanel).toBe(false);
    expect(growthChartCard.downloadName(ctx)).toBe("growth-chart.fhir.json");
    expect(growthChartCard.shareCaption?.(ctx).filename).toBe("growth-chart-qr.png");
    expect(html).toContain('id="summary"');
    expect(html).toContain('id="grw-curves"');
    expect(html).toContain('id="grw-visits"');
    expect(html).toContain("<svg");
    expect(html).toContain("Preterm Birth Recorded");
    expect(html).toContain("WHO / CDC Percentile Growth Curves");
  });
});

describe("Batch 3D — Dental & Periodontal Chart ViewModel & Card", () => {
  const perioBundle = loadJson("codecs/dental-chart/examples/stage3-periodontitis.json");
  const healthyBundle = loadJson("codecs/dental-chart/examples/healthy-adult.json");
  const implantBundle = loadJson("codecs/dental-chart/examples/restorative-implants.json");

  test("scoreDentalChart matches dental bundles and rejects empty bundles", () => {
    expect(scoreDentalChart(perioBundle)).toBe(100);
    expect(scoreDentalChart(healthyBundle)).toBe(100);
    expect(scoreDentalChart(implantBundle)).toBe(100);
    expect(scoreDentalChart({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extractDentalChartViewModel parses 32 teeth, 6-site probing ribbons, and notable findings", () => {
    const vm = extractDentalChartViewModel(perioBundle);
    expect(vm.teeth.size).toBe(32);
    expect(vm.odontogram.teethSlots.length).toBe(32);
    expect(vm.odontogram.ribbons.length).toBe(4);
    expect(vm.summary.sitesProbed).toBeGreaterThan(0);
    expect(vm.summary.sitesGe6mm).toBeGreaterThan(0);
    expect(vm.notableFindings.length).toBeGreaterThan(0);

    const healthyVm = extractDentalChartViewModel(healthyBundle);
    expect(healthyVm.teeth.size).toBe(32);
    expect(healthyVm.summary.sitesGe4mm).toBe(0);
    expect(healthyVm.summary.activeCariesTeeth).toBe(0);
    expect(healthyVm.notableFindings.length).toBe(11);

    const impVm = extractDentalChartViewModel(implantBundle);
    expect(impVm.summary.teethImplants).toBeGreaterThan(0);
  });

  test("DentalChartCard renders 32-tooth SVG odontogram and findings table via renderToStaticMarkup", () => {
    const ctx = makeCtx(perioBundle, "dental-chart");
    const html = renderToStaticMarkup(
      createElement(dentalChartCard.Component, {
        ctx,
        recActions: createElement("span", null, "Actions"),
        afterHeader: null,
      }),
    );
    expect(dentalChartCard.id).toBe("dental-chart");
    expect(dentalChartCard.hasDayPanel).toBe(false);
    expect(dentalChartCard.downloadName(ctx)).toMatch(/^dental-chart-.+\.fhir\.json$/);
    expect(dentalChartCard.shareCaption?.(ctx).filename).toMatch(/^dental-chart-.+-qr\.png$/);
    expect(html).toContain('id="summary"');
    expect(html).toContain('id="dc-odontogram"');
    expect(html).toContain('id="dc-findings"');
    expect(html).toContain('class="dc-svg"');
    expect(html).toContain("dc-caries-hatch");
    expect(html).toContain("#1");
    expect(html).toContain("#32");
  });
});

describe("Batch 3D — Cycle & Symptom Log ViewModel & Card", () => {
  const powerModel = loadJson("codecs/cycle-log/examples/power-tracker.model.json");
  const powerBundle = toBundle(powerModel);
  const vitalsModel = loadJson("codecs/cycle-log/examples/vitals-follow-up.model.json");
  const vitalsBundle = toBundle(vitalsModel);
  const minimalBundle = loadJson("codecs/cycle-log/profiles/fixtures/positive/pos-minimal-decoded.json");

  test("cycleLogCard.canRender scores cycle-log bundles and rejects non-cycle bundles", () => {
    expect(cycleLogCard.canRender(powerBundle)).toBe(100);
    expect(cycleLogCard.canRender(minimalBundle)).toBe(100);
    expect(cycleLogCard.canRender({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("pure-TS cycle-log helpers compute snapshot, calendar, day panel rows, and keyboard stepping", () => {
    const vm = transformBundle(powerBundle);
    const a = analyse(vm);
    const snap = extractCycleSnapshot(vm, a);
    expect(snap.loggedDays).toBeGreaterThan(0);
    expect(snap.categories.length).toBeGreaterThan(0);

    const cal = extractMonthCalendar(vm);
    expect(cal.length).toBeGreaterThan(0);

    const rows = buildDayPanelRows(vm, a);
    expect(rows[0]!.label).toBe("Bleeding");
    const day0 = extractDayPanelView(vm, a, rows, 0);
    expect(day0.rows.length).toBe(rows.length);
    expect(stepDayByKey(vm, a, 0, "ArrowRight")).toBe(1);
    expect(stepDayByKey(vm, a, 1, "ArrowLeft")).toBe(0);
  });

  test("CycleLogCard renders full record (#summary, #cycles, .who, [data-i], #day, SVG charts)", () => {
    const ctx = makeCtx(powerBundle, "cycle-log");
    const html = renderToStaticMarkup(
      createElement(cycleLogCard.Component, {
        ctx,
        recActions: createElement("span", null, "Actions"),
        afterHeader: null,
      }),
    );
    expect(cycleLogCard.id).toBe("cycle-log");
    expect(cycleLogCard.hasDayPanel).toBe(false);
    expect(cycleLogCard.downloadName(ctx)).toBe("cycle-log-pasted.fhir.json");
    expect(cycleLogCard.shareCaption?.(ctx).filename).toContain("cycle-record-");
    expect(html).toContain('class="vw"');
    expect(html).toContain('class="who"');
    expect(html).toContain('id="summary"');
    expect(html).toContain('id="overview"');
    expect(html).toContain('id="cycles"');
    expect(html).toContain('id="fertility"');
    expect(html).toContain('id="symptoms"');
    expect(html).toContain('data-i="0"');
    expect(html).toContain('<aside id="day" class="daypanel"');
    expect(html).toContain("<svg");

    // Also smoke-test a vitals-rich cycle-log record
    const vitalsCtx = makeCtx(vitalsBundle, "cycle-log");
    const vitalsHtml = renderToStaticMarkup(
      createElement(cycleLogCard.Component, {
        ctx: vitalsCtx,
        recActions: null,
        afterHeader: null,
      }),
    );
    expect(vitalsHtml).toContain('id="vitals"');
    expect(vitalsHtml).toContain("<svg");

    // Smoke-test measured fluid volume & post-ablation temperature window
    const cupBundle = toBundle(loadJson("codecs/cycle-log/examples/smart-cup-hmb.model.json"));
    const cupHtml = renderToStaticMarkup(
      createElement(cycleLogCard.Component, {
        ctx: makeCtx(cupBundle, "cycle-log"),
        recActions: null,
        afterHeader: null,
      }),
    );
    expect(cupHtml).toContain('id="volume"');
    expect(cupHtml).toContain("Fluid is not blood.");

    const ablationBundle = toBundle(loadJson("codecs/cycle-log/examples/post-ablation.model.json"));
    const ablationHtml = renderToStaticMarkup(
      createElement(cycleLogCard.Component, {
        ctx: makeCtx(ablationBundle, "cycle-log"),
        recActions: null,
        afterHeader: null,
      }),
    );
    expect(ablationHtml).toContain('id="summary"');
    expect(ablationHtml).toContain('<aside id="day" class="daypanel"');
  });

  test("React JSX automatically escapes untrusted strings in patient names", () => {
    const xssBundle = structuredClone(loadJson("codecs/genetic-pedigree/examples/minimal-nuclear-trio.json"));
    xssBundle.entry[0].resource.name = [{ text: '<img src=x onerror="alert(1)">' }];
    const html = renderToStaticMarkup(
      createElement(geneticPedigreeCard.Component, {
        ctx: makeCtx(xssBundle, "genetic-pedigree"),
        recActions: null,
        afterHeader: null,
      }),
    );
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });
});
