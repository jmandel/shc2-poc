import { resolveReactCards } from "../../../components/cards/index.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderContext } from "../renderers.ts";
import { extractFhirGenericViewModel } from "./fhir-generic.ts";
import { extractIpsSummaryViewModel } from "./ips-summary.ts";
import { fhirGenericCard } from "../../../components/cards/FhirGenericCard.tsx";
import { ipsSummaryCard } from "../../../components/cards/IpsSummaryCard.tsx";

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

  test("recognizes IPS content without requiring a profile declaration", () => {
    expect(resolveReactCards(mikkoBundle).map((m) => m.id)).toContain("ips-summary");
    expect(
      resolveReactCards({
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
      }).map((m) => m.id),
    ).toContain("ips-summary");
    expect(resolveReactCards({ resourceType: "Bundle", type: "collection", entry: [] }).map((m) => m.id)).not.toContain("ips-summary");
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

  test("keeps generic inspection available on unrelated records", () => {
    expect(resolveReactCards(labExample).map((m) => m.id)).toEqual(["fhir-generic"]);
    expect(resolveReactCards(r5MedExample).map((m) => m.id)).toEqual(["fhir-generic"]);
  });

  test("extracts resource groups, patient banner, and values from fhir-generic examples", () => {
    const labVm = extractFhirGenericViewModel(labExample);
    expect(labVm.total).toBeGreaterThan(0);
    expect(labVm.patient?.name).toBeTruthy();
    const obsGroup = labVm.groups.find((g) => g.resourceType === "Observation");
    expect(obsGroup).toBeDefined();
    expect(obsGroup!.anchorId).toBe("rt-observation");
    expect(obsGroup!.count).toBeGreaterThan(0);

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

    expect(html).toContain("FHIR Inspector");
    expect(html).toContain("Mei Chen</h1>");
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

describe("Batch 3B — Purity & Architectural Guardrails", () => {
  const vmFiles = [
    "web/core/viewer/view-models/ips-summary.ts",
    "web/core/viewer/view-models/fhir-generic.ts",
  ];

  const cardFiles = [
    "web/components/cards/IpsSummaryCard.tsx",
    "web/components/cards/FhirGenericCard.tsx",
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
