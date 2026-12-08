import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderContext } from "../renderers.ts";
import { extractFhirGenericViewModel, scoreFhirGeneric } from "./fhir-generic.ts";
import { extractIpsSummaryViewModel, scoreIps } from "./ips-summary.ts";
import { extractOncologyMcodeViewModel, scoreOncologyMcode } from "./oncology-mcode.ts";
import { extractPgxCpicViewModel, scorePgxCpic } from "./pgx-cpic.ts";
import { fhirGenericCard } from "../../../components/cards/FhirGenericCard.tsx";
import { ipsSummaryCard } from "../../../components/cards/IpsSummaryCard.tsx";
import { oncologyMcodeCard } from "../../../components/cards/OncologyMcodeCard.tsx";
import { pgxCpicCard } from "../../../components/cards/PgxCpicCard.tsx";

const ROOT = join(import.meta.dir, "../../../..");

function loadJson(relPath: string): any {
  return JSON.parse(readFileSync(join(ROOT, relPath), "utf8"));
}

function makeCtx(bundle: any, overrides: Partial<RenderContext> = {}): RenderContext {
  const text = JSON.stringify(bundle);
  return {
    source: { kind: "json", text },
    bundle,
    text,
    label: "Test sample record",
    hasCard: true,
    cardBytes: 912,
    bundleBytes: text.length,
    qrVersion: 24,
    ...overrides,
  };
}

function renderCardHtml(
  plugin: { Component: (props: any) => any },
  ctx: RenderContext,
): string {
  return renderToStaticMarkup(
    createElement(plugin.Component, {
      ctx,
      recActions: createElement("button", { type: "button", className: "test-rec-action" }, "Download"),
      afterHeader: createElement("div", { className: "test-after-header" }, "Trust Banner"),
    }),
  );
}

describe("Batch 3B — IPS Summary ViewModel & React Card", () => {
  const mikkoBundle = loadJson("web/site/demo-ips-mikko-bundle.json");

  test("scores IPS bundles accurately", () => {
    expect(scoreIps(mikkoBundle)).toBe(100);
    expect(
      scoreIps({
        resourceType: "Bundle",
        type: "document",
        entry: [
          {
            resource: {
              resourceType: "Composition",
              type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            },
          },
        ],
      }),
    ).toBe(85);
    expect(scoreIps({ resourceType: "Bundle", type: "collection", entry: [] })).toBe(0);
  });

  test("extracts Mikko EU IPS bundle cleanly into typed ViewModel", () => {
    const vm = extractIpsSummaryViewModel(mikkoBundle);
    expect(vm.patient.name).toBeTruthy();
    expect(vm.allergies.length).toBeGreaterThan(0);
    expect(vm.problems.length).toBeGreaterThan(0);
    expect(vm.medications.length).toBeGreaterThan(0);
    expect(vm.results.length).toBeGreaterThan(0);
    expect(vm.immunizations.length).toBeGreaterThan(0);
    expect(vm.devices.length).toBeGreaterThan(0);
    expect(vm.consents.length).toBeGreaterThan(0);
    expect(vm.kpis.historyTotal).toBeGreaterThan(0);
    expect(vm.jumpItems.some((j) => j.id === "ips-directives")).toBe(true);
    expect(vm.jumpItems.some((j) => j.id === "ips-allergies")).toBe(true);
  });

  test("renders IpsSummaryCard with exact classes, anchor IDs, and plugin metadata", () => {
    const ctx = makeCtx(mikkoBundle, { codecName: "ips-full" });
    const html = renderCardHtml(ipsSummaryCard, ctx);

    expect(ipsSummaryCard.id).toBe("ips-summary");
    expect(ipsSummaryCard.label).toBe("Patient Summary (IPS)");
    expect(ipsSummaryCard.handlesFlags).toBe(true);
    expect(ipsSummaryCard.handlesDenyConsents).toBe(true);
    expect(ipsSummaryCard.css).toContain(".ips-banner");
    expect(ipsSummaryCard.downloadName(ctx)).toMatch(/^ips-summary-.+\.fhir\.json$/);
    expect(ipsSummaryCard.shareCaption?.(ctx).filename).toMatch(/^ips-summary-.+-qr\.png$/);

    expect(html).toContain('class="ips-banner"');
    expect(html).toContain('class="ips-jump"');
    expect(html).toContain('id="ips-allergies"');
    expect(html).toContain('id="ips-problems"');
    expect(html).toContain('id="ips-meds"');
    expect(html).toContain('id="ips-results"');
    expect(html).toContain('id="ips-imms"');
    expect(html).toContain('id="ips-devices"');
    expect(html).toContain('id="ips-directives"');
    expect(html).toContain("test-rec-action");
    expect(html).toContain("test-after-header");
    expect(html).toContain("QR card size");
  });

  test("handles absent-allergy sentinel and HTML-unsafe strings safely", () => {
    const xssBundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          resource: {
            resourceType: "Composition",
            title: "<script>alert(1)</script> IPS",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
          },
        },
        {
          resource: {
            resourceType: "AllergyIntolerance",
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-allergy-info",
                  display: "No information about allergies",
                },
              ],
            },
          },
        },
      ],
    };
    const vm = extractIpsSummaryViewModel(xssBundle);
    expect(vm.allergies.length).toBe(0);
    expect(vm.allergyBannerMode).toBe("unknown");
    const html = renderCardHtml(ipsSummaryCard, makeCtx(xssBundle));
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("ips-allergy-unknown");
  });
});

describe("Batch 3B — Universal FHIR Generic ViewModel & React Card", () => {
  const labExample = loadJson("codecs/fhir-generic/examples/lab-bmp-cbc.json").bundle;
  const r5MedExample = loadJson("codecs/fhir-generic/examples/r5-medication-summary.json").bundle;

  test("scores any FHIR Bundle with fallback priority 1", () => {
    expect(scoreFhirGeneric(labExample)).toBe(1);
    expect(scoreFhirGeneric(r5MedExample)).toBe(1);
    expect(scoreFhirGeneric(null)).toBe(0);
  });

  test("extracts resource groups, patient banner, and values from fhir-generic examples", () => {
    const labVm = extractFhirGenericViewModel(labExample);
    expect(labVm.total).toBeGreaterThan(0);
    expect(labVm.patient?.name).toBeTruthy();
    const obsGroup = labVm.groups.find((g) => g.resourceType === "Observation");
    expect(obsGroup).toBeDefined();
    expect(obsGroup!.anchorId).toBe("rt-observation");
    expect(obsGroup!.rows.length).toBeGreaterThan(0);

    const r5Vm = extractFhirGenericViewModel(r5MedExample);
    expect(r5Vm.total).toBeGreaterThan(0);
    expect(r5Vm.groups.length).toBeGreaterThan(0);
  });

  test("renders FhirGenericCard with exact metadata, mix bar, and tables", () => {
    const ctx = makeCtx(labExample, { codecName: "fhir-generic", codecId: 2 });
    const html = renderCardHtml(fhirGenericCard, ctx);

    expect(fhirGenericCard.id).toBe("fhir-generic");
    expect(fhirGenericCard.isGeneric).toBe(true);
    expect(fhirGenericCard.label).toBe("Universal FHIR Inspector");
    expect(fhirGenericCard.downloadName(ctx)).toBe("fhir-generic.fhir.json");
    expect(fhirGenericCard.shareCaption?.(ctx)).toEqual({
      caption: "SMART Health Cards Lab record (fhir-generic)",
      filename: "fhir-generic-qr.png",
    });

    expect(html).toContain("FHIR record (fhir-generic)");
    expect(html).toContain('class="generic-pat-banner"');
    expect(html).toContain('id="summary"');
    expect(html).toContain('id="rt-observation"');
    expect(html).toContain("test-rec-action");
    expect(html).toContain("test-after-header");
  });

  test("renders empty Bundle cleanly", () => {
    const empty = { resourceType: "Bundle", type: "collection", entry: [] };
    const html = renderCardHtml(fhirGenericCard, makeCtx(empty));
    expect(html).toContain("This Bundle contains no entries.");
  });
});

describe("Batch 3B — Oncology mCODE ViewModel & React Card", () => {
  const jennyBundle = loadJson("web/site/demo-mcode-jenny-m-bundle.json");
  const msiImmunoBundle = loadJson(
    "codecs/oncology-mcode/examples/colorectal-msi-h-immunotherapy.json",
  ).bundle;
  const breastBundle = loadJson(
    "codecs/oncology-mcode/examples/breast-cancer-survivorship.json",
  ).bundle;

  test("scores mCODE bundles accurately", () => {
    expect(scoreOncologyMcode(jennyBundle)).toBe(100);
    expect(scoreOncologyMcode(msiImmunoBundle)).toBe(100);
    expect(scoreOncologyMcode(breastBundle)).toBe(100);
    expect(scoreOncologyMcode({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extracts Jenny M., MSI-H immunotherapy, and breast survivorship ViewModels", () => {
    const jennyVm = extractOncologyMcodeViewModel(jennyBundle);
    expect(jennyVm.patient.name).toBeTruthy();
    expect(jennyVm.primary).not.toBeNull();
    expect(jennyVm.biomarkers.length).toBeGreaterThan(0);

    const msiVm = extractOncologyMcodeViewModel(msiImmunoBundle);
    expect(msiVm.stage).not.toBeNull();
    expect(msiVm.regimens.length).toBeGreaterThan(0);
    expect(msiVm.biomarkers.length).toBeGreaterThan(0);

    const breastVm = extractOncologyMcodeViewModel(breastBundle);
    expect(breastVm.primary).not.toBeNull();
    expect(breastVm.radiations.length + breastVm.surgeries.length).toBeGreaterThan(0);
  });

  test("renders OncologyMcodeCard with exact classes, anchor IDs, and plugin metadata", () => {
    const ctx = makeCtx(jennyBundle, { codecName: "oncology-mcode" });
    const html = renderCardHtml(oncologyMcodeCard, ctx);

    expect(oncologyMcodeCard.id).toBe("oncology-mcode");
    expect(oncologyMcodeCard.label).toBe("Oncology Passport (mCODE)");
    expect(oncologyMcodeCard.handlesFlags).toBe(true);
    expect(oncologyMcodeCard.css).toContain(".onc-hero");
    expect(oncologyMcodeCard.downloadName(ctx)).toBe("oncology-mcode.fhir.json");
    expect(oncologyMcodeCard.shareCaption?.(ctx).filename).toBe("oncology-mcode-qr.png");

    expect(html).toContain("Oncology Passport");
    expect(html).toContain('class="onc-hero"');
    expect(html).toContain('class="onc-stage-box"');
    expect(html).toContain('id="summary"');
    expect(html).toContain('id="onc-biomarkers"');
    expect(html).toContain("test-rec-action");
    expect(html).toContain("test-after-header");

    // Also smoke test immunotherapy + survivorship variants
    const msiHtml = renderCardHtml(oncologyMcodeCard, makeCtx(msiImmunoBundle));
    expect(msiHtml).toContain('id="onc-regimens"');

    const breastHtml = renderCardHtml(oncologyMcodeCard, makeCtx(breastBundle));
    expect(breastHtml).toContain("onc-rad-card");
  });
});

describe("Batch 3B — Pharmacogenomics CPIC ViewModel & React Card", () => {
  const highRiskBundle = loadJson("codecs/pgx-cpic/examples/high-risk-multi.json").bundle;
  const allNormalBundle = loadJson("codecs/pgx-cpic/examples/all-normal-14.json").bundle;

  test("scores PGx CPIC bundles accurately", () => {
    expect(scorePgxCpic(highRiskBundle)).toBe(100);
    expect(scorePgxCpic(allNormalBundle)).toBe(100);
    expect(scorePgxCpic({ resourceType: "Bundle", entry: [] })).toBe(0);
  });

  test("extracts high-risk and all-normal PGx ViewModels accurately", () => {
    const hrVm = extractPgxCpicViewModel(highRiskBundle);
    expect(hrVm.genes.length).toBeGreaterThan(0);
    expect(hrVm.alerts.length).toBeGreaterThan(0);
    expect(hrVm.highCount).toBeGreaterThan(0);
    expect(hrVm.abnormalGenes).toBeGreaterThan(0);

    const normVm = extractPgxCpicViewModel(allNormalBundle);
    expect(normVm.genes.length).toBeGreaterThanOrEqual(14);
    expect(normVm.alerts.length).toBe(0);
    expect(normVm.highCount).toBe(0);
    expect(normVm.modCount).toBe(0);
  });

  test("renders PgxCpicCard for both high-risk alerts and all-clear calm state", () => {
    const hrCtx = makeCtx(highRiskBundle, { codecName: "pgx-cpic" });
    const hrHtml = renderCardHtml(pgxCpicCard, hrCtx);

    expect(pgxCpicCard.id).toBe("pgx-cpic");
    expect(pgxCpicCard.label).toBe("Pharmacogenomics (CPIC)");
    expect(pgxCpicCard.css).toContain(".pgx-alert-high");
    expect(pgxCpicCard.downloadName(hrCtx)).toMatch(/^pgx-cpic-.+\.fhir\.json$/);
    expect(pgxCpicCard.shareCaption?.(hrCtx).filename).toMatch(/^pgx-cpic-.+-qr\.png$/);

    expect(hrHtml).toContain('id="summary"');
    expect(hrHtml).toContain('id="pgx-alerts"');
    expect(hrHtml).toContain('id="pgx-genes"');
    expect(hrHtml).toContain("pgx-alert-high");
    expect(hrHtml).toContain("pgx-dip");
    expect(hrHtml).toContain("test-rec-action");
    expect(hrHtml).toContain("test-after-header");

    const normHtml = renderCardHtml(pgxCpicCard, makeCtx(allNormalBundle));
    expect(normHtml).toContain("pgx-calm");
    expect(normHtml).toContain("ALL CLEAR");
  });
});

describe("Batch 3B — Purity & Architectural Guardrails", () => {
  const vmFiles = [
    "web/core/viewer/view-models/ips-summary.ts",
    "web/core/viewer/view-models/fhir-generic.ts",
    "web/core/viewer/view-models/oncology-mcode.ts",
    "web/core/viewer/view-models/pgx-cpic.ts",
  ];

  const cardFiles = [
    "web/components/cards/IpsSummaryCard.tsx",
    "web/components/cards/FhirGenericCard.tsx",
    "web/components/cards/OncologyMcodeCard.tsx",
    "web/components/cards/PgxCpicCard.tsx",
  ];

  test("ViewModels have zero React, DOM, HTML, or node:* dependencies", () => {
    for (const rel of vmFiles) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src).not.toMatch(/from\s+["']react["']/);
      expect(src).not.toMatch(/from\s+["']node:/);
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toMatch(/\bdocument\./);
      expect(src).not.toMatch(/\bwindow\./);
    }
  });

  test("Cards use zero dangerouslySetInnerHTML and zero esc()", () => {
    for (const rel of cardFiles) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toMatch(/\besc\(/);
    }
  });
});
