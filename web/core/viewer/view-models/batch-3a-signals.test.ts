import { resolveReactCards } from "../../../components/cards/index.ts";
/**
 * web/core/viewer/view-models/batch-3a-signals.test.ts
 *
 * Pure ViewModel unit tests (zero DOM) + React `renderToStaticMarkup` smoke tests
 * for Stage M3 Batch 3A clinical viewer cards:
 *   1. cgm-agp (`extractCgmAgpViewModel` + `cgmAgpCard`)
 *   2. ecg-strip (`extractEcgStripViewModel` + `ecgStripCard`)
 *   3. insurance-card (`extractInsuranceCardViewModel` + `insuranceCard`)
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  extractCgmAgpMeta,
  extractCgmAgpViewModel,
} from "./cgm-agp.ts";
import {
  estimateHeartRate,
  extractEcgStripViewModel,
} from "./ecg-strip.ts";
import {
  extractInsuranceCardViewModel,
} from "./insurance-card.ts";

import { cgmAgpCard } from "../../../components/cards/CgmAgpCard.tsx";
import { ecgStripCard } from "../../../components/cards/EcgStripCard.tsx";
import { insuranceCard } from "../../../components/cards/InsuranceCard.tsx";
import type { ReactCardPlugin } from "../../../components/cards/registry.ts";
import type { RenderContext } from "../renderers.ts";

const ROOT = resolve(import.meta.dir, "../../../..");

function loadExampleBundle(relPath: string): any {
  const raw = JSON.parse(readFileSync(resolve(ROOT, relPath), "utf8"));
  return raw?.bundle ?? raw;
}

function makeCtx(bundle: any, overrides: Partial<RenderContext> = {}): RenderContext {
  const text = JSON.stringify(bundle);
  return {
    source: { kind: "json", text },
    bundle,
    text,
    label: "Test fixture",
    hasCard: true,
    cardBytes: 850,
    bundleBytes: new TextEncoder().encode(text).length,
    qrVersion: 18,
    ...overrides,
  };
}

function renderCardMarkup(plugin: ReactCardPlugin, bundle: any, overrides: Partial<RenderContext> = {}): string {
  const ctx = makeCtx(bundle, overrides);
  return renderToStaticMarkup(
    createElement(plugin.Component, {
      ctx,
      recActions: createElement("button", { type: "button" }, "Show QR"),
      afterHeader: createElement("div", { "data-after-header": "1" }, "Trust Banner"),
    }),
  );
}

/* =========================================================================
 * 1. CGM / AGP
 * ========================================================================= */
describe("cgm-agp ViewModel & Card", () => {
  const compactBundle = loadExampleBundle("codecs/cgm-agp/examples/clinic-3d-compact.json");
  const hybridBundle = loadExampleBundle("codecs/cgm-agp/examples/clinic-3d-hybrid-shl.json");
  const libre7dBundle = loadExampleBundle("codecs/cgm-agp/examples/libre-7d-exact.json");

  test("recognizes CGM records including unprofiled observations", () => {
    expect(resolveReactCards(compactBundle).map((m) => m.id)).toContain("cgm-agp");
    expect(resolveReactCards(libre7dBundle).map((m) => m.id)).toContain("cgm-agp");
    // Identifying LOINC codes can be present without a profile declaration.
    const loincOnly = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Observation",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            effectiveDateTime: "2026-01-10T08:00:00Z",
            valueQuantity: { value: 112, unit: "mg/dL" },
          },
        },
      ],
    };
    expect(resolveReactCards(loincOnly).map((m) => m.id)).toContain("cgm-agp");
    expect(resolveReactCards({ resourceType: "Bundle", entry: [] }).map((m) => m.id)).not.toContain("cgm-agp");
  });

  test("extracts summary KPIs, 5-band TIR, monotonic AGP percentiles, and daily traces", () => {
    const vm = extractCgmAgpViewModel(compactBundle);
    expect(vm.readings.length).toBeGreaterThan(100);
    expect(vm.summary.meanMgdl).toBeGreaterThan(60);
    expect(vm.summary.gmiPct).toBeGreaterThan(4);
    expect(vm.summary.cvPct).toBeGreaterThan(0);
    expect(vm.tirBands).not.toBeNull();
    expect(vm.tirBands!.length).toBe(5);

    const tirSum = vm.tirBands!.reduce((s, b) => s + b.pct, 0);
    expect(tirSum).toBeGreaterThan(99);
    expect(tirSum).toBeLessThan(101);

    expect(vm.agpChart).not.toBeNull();
    expect(vm.agpChart!.bins.length).toBeGreaterThan(10);
    for (const bin of vm.agpChart!.bins) {
      expect(bin.p5).toBeLessThanOrEqual(bin.p25);
      expect(bin.p25).toBeLessThanOrEqual(bin.p50);
      expect(bin.p50).toBeLessThanOrEqual(bin.p75);
      expect(bin.p75).toBeLessThanOrEqual(bin.p95);
    }
    expect(vm.agpChart!.p50Path).toMatch(/^M[\d.,]+/);
    expect(vm.agpChart!.outerRibbonPath).toContain("Z");

    expect(vm.dailyGrid).not.toBeNull();
    expect(vm.dailyGrid!.days.length).toBeGreaterThanOrEqual(2);
    expect(vm.dailyGrid!.days[0]!.basePaths.length).toBeGreaterThan(0);

    const meta = extractCgmAgpMeta(compactBundle);
    expect(meta.slug).toBe(vm.slug);
    expect(meta.rangeText).toBe(vm.rangeText);
  });

  test("an unrelated Observation called gmi cannot override the coded glucose metrics", () => {
    const vm = extractCgmAgpViewModel({
      resourceType: "Bundle",
      entry: [
        { resource: {
          resourceType: "Observation",
          id: "gmi",
          code: { coding: [{ system: "http://loinc.org", code: "104638-2" }] },
          valueQuantity: { value: 32, unit: "%" },
        } },
      ],
    });
    expect(vm.summary.cvPct).toBe(32);
    expect(vm.summary.gmiPct).toBeNull();
  });

  test("an incomplete TIR observation does not report missing bands as zero", () => {
    const bundle = {
      resourceType: "Bundle",
      entry: [
        { resource: {
          resourceType: "Observation",
          code: { coding: [{ system: "http://loinc.org", code: "106793-3" }] },
          component: [{ code: { coding: [{ system: "http://loinc.org", code: "97510-2" }] }, valueQuantity: { value: 93 } }],
        } },
        { resource: {
          resourceType: "Observation",
          code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
          effectiveDateTime: "2026-01-10T08:00:00Z",
          valueQuantity: { value: 112, unit: "mg/dL" },
        } },
      ],
    };
    const vm = extractCgmAgpViewModel(bundle);
    expect(vm.tirBands).toBeNull();
    const html = renderCardMarkup(cgmAgpCard, bundle);
    expect(html).toContain("Incomplete or invalid glucose ranges");
    expect(html).toContain("Calculated from the included readings");
    expect(html).not.toContain('class="cgm-tir-bar"');
    const rawOnly = extractCgmAgpViewModel({ ...bundle, entry: bundle.entry.slice(1) });
    expect(rawOnly.summary.tir?.target).toBe(100);
    expect(rawOnly.summary.calculated).toContain("range percentages by reading count");
  });

  test("renders declarative React TSX/SVG markup with truthful fidelity copy", () => {
    expect(cgmAgpCard.id).toBe("cgm-agp");
    expect(cgmAgpCard.label).toBe("CGM / AGP");
    expect(cgmAgpCard.css).toContain(".cgm-agp-svg");

    const html = renderCardMarkup(cgmAgpCard, compactBundle, { codecName: "cgm-agp" });
    expect(html).toContain("<svg");
    expect(html).toContain('class="cgm-agp-svg"');
    expect(html).toContain('class="cgm-day-svg"');
    expect(html).toContain("Ambulatory Glucose Profile");
    expect(html).toContain("Time in Ranges (ADA / ATTD)");
    expect(html).toContain('data-after-header="1"');
    expect(html).toContain("Show QR");
    expect(html).toContain('<nav class="jump"');
    expect(html).toContain("Time in range");
    expect(html).toContain('aria-label="24-hour profile by sensor time"');
    expect(html).not.toMatch(/100%\s*lossless/i);

    const hybridHtml = renderCardMarkup(cgmAgpCard, hybridBundle, { codecName: "cgm-agp" });
    expect(hybridHtml).toContain("<svg");
    expect(hybridHtml).not.toMatch(/100%\s*lossless/i);

    const ctx = makeCtx(compactBundle);
    expect(cgmAgpCard.downloadName(ctx)).toMatch(/^cgm-agp-\d{4}-\d{2}-\d{2}\.fhir\.json$/);
    expect(cgmAgpCard.shareCaption!(ctx).filename).toMatch(/^cgm-agp-\d{4}-\d{2}-\d{2}-qr\.png$/);
  });
});

/* =========================================================================
 * 2. ECG Rhythm Strip
 * ========================================================================= */
describe("ecg-strip ViewModel & Card", () => {
  const nsrBundle = loadExampleBundle("codecs/ecg-strip/examples/nsr.json");
  const afibBundle = loadExampleBundle("codecs/ecg-strip/examples/afib.json");
  const sixLeadBundle = loadExampleBundle("codecs/ecg-strip/examples/wearable-6lead-limb.json");

  test("distinguishes ECG records from unspecified sampled data", () => {
    expect(resolveReactCards(nsrBundle).map((m) => m.id)).toContain("ecg-strip");
    expect(resolveReactCards(sixLeadBundle).map((m) => m.id)).toContain("ecg-strip");
    const genericSampled = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Observation",
            valueSampledData: { period: 4, factor: 0.005, origin: { value: 0 }, data: "0 10 20 0" },
          },
        },
      ],
    };
    expect(resolveReactCards(genericSampled).map((m) => m.id)).not.toContain("ecg-strip");
    expect(resolveReactCards({ resourceType: "Bundle", entry: [] }).map((m) => m.id)).not.toContain("ecg-strip");
  });

  test("extracts single-lead NSR and 6-lead limb waveforms with HR estimation and paper geometry", () => {
    const nsrVm = extractEcgStripViewModel(nsrBundle);
    expect(nsrVm.leads.length).toBe(1);
    expect(nsrVm.isSixLeadLimb).toBe(false);
    expect(nsrVm.primary).not.toBeNull();
    expect(nsrVm.primary!.samples.length).toBeGreaterThan(500);
    expect(nsrVm.hr?.bpm).toBeGreaterThan(40);
    expect(nsrVm.hr?.bpm).toBeLessThan(150);
    expect(nsrVm.leadCharts.length).toBe(1);
    expect(nsrVm.leadCharts[0]!.rows.length).toBeGreaterThanOrEqual(1);
    expect(nsrVm.leadCharts[0]!.rows[0]!.calPath).toContain("L 3.0");
    expect(nsrVm.leadCharts[0]!.rows[0]!.polylinePoints.length).toBeGreaterThan(50);

    const afibVm = extractEcgStripViewModel(afibBundle);
    expect(afibVm.hr?.beats).toBeGreaterThan(2);

    const sixVm = extractEcgStripViewModel(sixLeadBundle);
    expect(sixVm.isSixLeadLimb).toBe(true);
    expect(sixVm.leads.map((l) => l.leadName)).toEqual(["I", "II", "III", "aVR", "aVL", "aVF"]);
    expect(sixVm.wiredLeads.length).toBe(2);
    expect(sixVm.derivedLeads.length).toBe(4);
    expect(sixVm.primary?.leadName).toBe("II");
    expect(sixVm.slug).toBe("6lead-limb");
    expect(sixVm.leadCharts.length).toBe(6);

    // Direct HR estimator handles short signals gracefully
    expect(estimateHeartRate([0, 0.1, 0], 250).bpm).toBeNull();
  });

  test("renders declarative React TSX/SVG graph paper and truthful fidelity copy", () => {
    expect(ecgStripCard.id).toBe("ecg-strip");
    expect(ecgStripCard.label).toBe("ECG Rhythm Strip");
    expect(ecgStripCard.css).toContain(".ecg-svg");

    const nsrHtml = renderCardMarkup(ecgStripCard, nsrBundle, { codecName: "ecg-strip" });
    expect(nsrHtml).toContain("<svg");
    expect(nsrHtml).toContain('class="ecg-svg"');
    expect(nsrHtml).toContain("25 mm/s");
    expect(nsrHtml).toContain('aria-label="Waveform display"');
    expect(nsrHtml).toContain("Expand");
    expect(nsrHtml).toContain("<polyline");
    expect(nsrHtml).toContain("1 mV");
    expect(nsrHtml).toContain('data-after-header="1"');
    expect(nsrHtml).not.toMatch(/100%\s*lossless/i);

    const sixHtml = renderCardMarkup(ecgStripCard, sixLeadBundle, { codecName: "ecg-strip" });
    expect(sixHtml).toContain("ecg-limb-grid");
    expect(sixHtml).toContain("codec-derived");
    expect(sixHtml).toContain("Einthoven/Goldberger");
    expect(sixHtml).not.toMatch(/100%\s*lossless/i);

    const ctx6 = makeCtx(sixLeadBundle);
    expect(ecgStripCard.downloadName(ctx6)).toBe("ecg-strip-6lead-limb.fhir.json");
    expect(ecgStripCard.shareCaption!(ctx6).filename).toBe("ecg-strip-6lead-limb-qr.png");
  });
});

/* =========================================================================
 * 3. Digital Health Insurance Card
 * ========================================================================= */
describe("insurance-card ViewModel & Card", () => {
  const familyPpoBundle = loadExampleBundle("codecs/insurance-card/examples/family-ppo-full.json");
  const c4dicHybridBundle = loadExampleBundle("codecs/insurance-card/examples/c4dic-hybrid-shl.json");
  const hdhpBundle = loadExampleBundle("codecs/insurance-card/examples/hdhp-hsa-individual.json");
  const minimalRxBundle = loadExampleBundle("codecs/insurance-card/examples/minimal-pharmacy-card.json");

  test("recognizes coverage records", () => {
    expect(resolveReactCards(familyPpoBundle).map((m) => m.id)).toContain("insurance-card");
    expect(resolveReactCards(c4dicHybridBundle).map((m) => m.id)).toContain("insurance-card");
    expect(resolveReactCards(minimalRxBundle).map((m) => m.id)).toContain("insurance-card");
    const plainCov = {
      resourceType: "Bundle",
      type: "collection",
      entry: [{ resource: { resourceType: "Coverage", status: "active" } }],
    };
    expect(resolveReactCards(plainCov).map((m) => m.id)).toContain("insurance-card");
    expect(resolveReactCards({ resourceType: "Bundle", entry: [] }).map((m) => m.id)).not.toContain("insurance-card");
  });

  test("extracts wallet identity, Rx routing, cost-sharing benefits, and deductible/OOP limits chart", () => {
    const vm = extractInsuranceCardViewModel(familyPpoBundle);
    expect(vm.payerName.length).toBeGreaterThan(0);
    expect(vm.memberName.length).toBeGreaterThan(0);
    expect(vm.hasRx).toBe(true);
    expect(vm.rxBin.length).toBeGreaterThan(0);
    expect(vm.benefits.length).toBeGreaterThan(0);
    expect(vm.limitsChart).not.toBeNull();
    expect(vm.limitsChart!.rows.length).toBeGreaterThan(0);
    expect(vm.limitsChart!.gridTicks.length).toBe(5);
    expect(vm.deductibleKpi).not.toBeNull();
    expect(vm.oopMaxKpi).not.toBeNull();

    const hdhpVm = extractInsuranceCardViewModel(hdhpBundle);
    expect(hdhpVm.benefits.length).toBeGreaterThan(0);

    const minVm = extractInsuranceCardViewModel(minimalRxBundle);
    expect(minVm.hasRx).toBe(true);
  });

  test("renders declarative React TSX/SVG card and blocks XSS / unsafe URLs / SVG attachments", () => {
    expect(insuranceCard.id).toBe("insurance-card");
    expect(insuranceCard.label).toBe("Health Insurance Card");
    expect(insuranceCard.css).toContain(".ins-wallet");

    const html = renderCardMarkup(insuranceCard, familyPpoBundle);
    expect(html).toContain('class="ins-wallet"');
    expect(html).toContain("Pharmacy Claims Routing (NCPDP)");
    expect(html).toContain("<svg");
    expect(html).toContain("ins-oon-hatch");
    expect(html).toContain("Benefit Cost-Sharing");
    expect(html).toContain("Payer Contacts &amp; Claims Billing");
    expect(html).toContain('data-after-header="1"');

    // Security check: reject javascript:/http:/userinfo URLs, SVG image extensions, and escape XSS strings
    const hostileBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ text: '<img src=x onerror=alert(1)>' }],
          },
        },
        {
          resource: {
            resourceType: "Organization",
            id: "o1",
            name: "<script>alert(1)</script>",
            contact: [
              {
                purpose: { coding: [{ code: "PATINF" }] },
                telecom: [
                  { system: "url", value: "javascript:alert(1)" },
                  { system: "url", value: "http://insecure.example.com" },
                  { system: "url", value: "https://user:pass@portal.example.com" },
                  { system: "url", value: "https://portal.example.com/member" },
                ],
              },
            ],
          },
        },
        {
          resource: {
            resourceType: "Coverage",
            id: "c1",
            status: "cancelled",
            beneficiary: { reference: "Patient/p1" },
            extension: [
              {
                url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Barcode-extension",
                extension: [
                  {
                    url: "image",
                    valueAttachment: {
                      contentType: "image/svg+xml",
                      data: "PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    };

    const hostileVm = extractInsuranceCardViewModel(hostileBundle);
    expect(hostileVm.isCancelled).toBe(true);
    expect(hostileVm.barcodeImage).toBeNull();
    expect(hostileVm.contacts.filter((c) => c.safeUrl !== "").map((c) => c.safeUrl)).toEqual([
      "https://portal.example.com/member",
    ]);

    const hostileHtml = renderCardMarkup(insuranceCard, hostileBundle);
    expect(hostileHtml).not.toContain("<script>");
    expect(hostileHtml).not.toContain("<img src=x");
    expect(hostileHtml).not.toMatch(/href=["']\s*javascript:/i);
    expect(hostileHtml).not.toContain('href="http://insecure.example.com"');
    expect(hostileHtml).not.toContain('href="https://user:pass@');
    expect(hostileHtml).not.toContain("image/svg+xml");
    expect(hostileHtml).toContain("COVERAGE CANCELLED / INACTIVE");
    expect(hostileHtml).toContain('href="https://portal.example.com/member"');

    const ctx = makeCtx(familyPpoBundle);
    expect(insuranceCard.downloadName(ctx)).toBe("insurance-card.fhir.json");
    expect(insuranceCard.shareCaption!(ctx).filename).toBe("insurance-card-qr.png");
  });
});

/* =========================================================================
 * 5. Cross-domain isolation
 * ========================================================================= */
describe("Cross-domain isolation (Batch 3A)", () => {
  const cgm = loadExampleBundle("codecs/cgm-agp/examples/clinic-3d-compact.json");
  const ecg = loadExampleBundle("codecs/ecg-strip/examples/nsr.json");
  const ins = loadExampleBundle("codecs/insurance-card/examples/family-ppo-full.json");

  test("each specialist view matches only the corresponding example", () => {
    expect(resolveReactCards(cgm).map((m) => m.id)).toEqual(["cgm-agp", "fhir-generic"]);
    expect(resolveReactCards(ecg).map((m) => m.id)).toEqual(["ecg-strip", "fhir-generic"]);
    expect(resolveReactCards(ins).map((m) => m.id)).toEqual(["insurance-card", "fhir-generic"]);
  });
});
